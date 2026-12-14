//! XMODEM (electerm app/server/xmodem.js): one file per session, 128-byte
//! blocks out (1K blocks accepted in), CRC-16 when the receiver asks with
//! 'C', else the 8-bit checksum. Started from the UI: nothing on the wire
//! announces it.

use std::fs::File;
use std::io::{Read, Write};
use std::path::Path;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use super::{unique_path, Current, Io, Res};

const SOH: u8 = 0x01;
const STX: u8 = 0x02;
const EOT: u8 = 0x04;
const ACK: u8 = 0x06;
const NAK: u8 = 0x15;
const CAN: u8 = 0x18;
const CRC: u8 = b'C';
const BLOCK: usize = 128;
const MAX_RETRIES: u32 = 10;
/// A waiting receiver repeats its start request this often ('C' three times, then NAK = checksum).
const START_EVERY: Duration = Duration::from_secs(3);
const ACK_TIMEOUT: Duration = Duration::from_secs(10);

fn crc16(data: &[u8]) -> u16 {
    data.iter().fold(0u16, |mut crc, &b| {
        crc ^= u16::from(b) << 8;
        for _ in 0..8 {
            crc = if crc & 0x8000 != 0 { (crc << 1) ^ 0x1021 } else { crc << 1 };
        }
        crc
    })
}

fn checksum(data: &[u8]) -> u8 {
    data.iter().fold(0u8, |a, &b| a.wrapping_add(b))
}

fn packet(block: u8, data: &[u8], crc: bool) -> Vec<u8> {
    let mut p = vec![SOH, block, !block];
    p.extend_from_slice(data);
    p.resize(3 + BLOCK, 0x1a); // SUB pads the last block
    if crc {
        p.extend_from_slice(&crc16(&p[3..]).to_be_bytes());
    } else {
        p.push(checksum(&p[3..]));
    }
    p
}

impl Io<'_> {
    fn xmodem_abort<T>(&self, why: &str) -> Res<T> {
        self.to_remote(vec![CAN; 8]);
        Err(why.into())
    }

    /// [`Io::recv`]; a cancel tells the remote too.
    fn xrecv(&self, timeout: Duration) -> Res<Option<Vec<u8>>> {
        self.recv(timeout).or_else(|e| self.xmodem_abort(&e))
    }

    pub(super) fn xmodem_receive(&mut self, dir: &Path) -> Res<()> {
        let secs = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
        let name = format!("xmodem_{secs}.bin");
        let path = unique_path(dir, &name);
        let file = File::create(&path).map_err(|e| format!("{}: {e}", path.display()))?;
        let mut c = Current { file, name, path, size: 0, done: 0 };
        let res = self.xmodem_receive_into(&mut c);
        if res.is_err() && c.done == 0 {
            let _ = std::fs::remove_file(&c.path);
        }
        res
    }

    fn xmodem_receive_into(&mut self, c: &mut Current) -> Res<()> {
        let (mut buf, mut crc, mut started, mut expected) = (Vec::<u8>::new(), true, false, 1u8);
        let (mut quiet, mut bad) = (0, 0);
        self.to_remote(vec![CRC]);
        loop {
            if self.cancelled() {
                return self.xmodem_abort("cancelled");
            }
            // whole packets out of what is buffered; anything before a packet is noise
            while let Some(at) = buf.iter().position(|b| matches!(*b, SOH | STX | EOT | CAN)) {
                buf.drain(..at);
                let len = match buf[0] {
                    EOT => {
                        self.to_remote(vec![ACK]);
                        c.size = c.done;
                        self.progress(c, true);
                        return Ok(());
                    }
                    CAN => return Err("cancelled by the remote".into()),
                    SOH => 128,
                    _ => 1024,
                };
                let total = 3 + len + if crc { 2 } else { 1 };
                if buf.len() < total {
                    break;
                }
                let p: Vec<u8> = buf.drain(..total).collect();
                started = true;
                let data = &p[3..3 + len];
                let sum_ok = if crc { p[3 + len..] == crc16(data).to_be_bytes() } else { p[3 + len] == checksum(data) };
                if p[1] != !p[2] || !sum_ok {
                    bad += 1;
                    if bad > MAX_RETRIES {
                        return self.xmodem_abort("too many errors");
                    }
                    self.to_remote(vec![NAK]);
                } else if p[1] == expected {
                    if let Err(e) = c.file.write_all(data) {
                        return self.xmodem_abort(&e.to_string());
                    }
                    c.done += len as u64;
                    self.progress(c, false);
                    expected = expected.wrapping_add(1);
                    bad = 0;
                    self.to_remote(vec![ACK]);
                } else if p[1] == expected.wrapping_sub(1) {
                    self.to_remote(vec![ACK]); // our ACK got lost: a repeat
                } else {
                    return self.xmodem_abort("blocks out of order");
                }
            }
            if !buf.iter().any(|b| matches!(*b, SOH | STX)) {
                buf.clear();
            }
            match self.xrecv(if started { ACK_TIMEOUT } else { START_EVERY })? {
                Some(b) => {
                    quiet = 0;
                    buf.extend_from_slice(&b);
                }
                None => {
                    quiet += 1;
                    if quiet > MAX_RETRIES {
                        return self.xmodem_abort("timeout");
                    }
                    if !started && quiet >= 3 {
                        crc = false;
                    }
                    self.to_remote(vec![if started || !crc { NAK } else { CRC }]);
                }
            }
        }
    }

    pub(super) fn xmodem_send(&mut self, path: &Path) -> Res<()> {
        let mut c = self.open(path)?;
        // the first message is the terminal's last output: a waiting `rx` already said 'C' / NAK
        let tail = self.xrecv(Duration::ZERO)?.unwrap_or_default();
        let mut crc = match tail.last() {
            Some(&CRC) => Some(true),
            Some(&NAK) => Some(false),
            _ => None,
        };
        let mut quiet = 0;
        while crc.is_none() {
            if self.cancelled() {
                return self.xmodem_abort("cancelled");
            }
            match self.xrecv(ACK_TIMEOUT)? {
                Some(b) => match b.iter().find(|x| matches!(**x, CRC | NAK | CAN)) {
                    Some(&CAN) => return Err("cancelled by the remote".into()),
                    Some(&x) => crc = Some(x == CRC),
                    None => {}
                },
                None => {
                    quiet += 1;
                    if quiet >= 6 {
                        return self.xmodem_abort("the remote did not start receiving");
                    }
                }
            }
        }
        let crc = crc == Some(true);
        let mut block = 1u8;
        let mut data = Vec::with_capacity(BLOCK);
        loop {
            data.clear();
            (&mut c.file).take(BLOCK as u64).read_to_end(&mut data).map_err(|e| e.to_string())?;
            if data.is_empty() {
                break;
            }
            self.xmodem_deliver(&packet(block, &data, crc))?;
            c.done += data.len() as u64;
            self.progress(&c, false);
            block = block.wrapping_add(1);
        }
        self.xmodem_deliver(&[EOT])?;
        self.progress(&c, true);
        Ok(())
    }

    /// Send until ACKed; a NAK or silence sends it again.
    fn xmodem_deliver(&mut self, p: &[u8]) -> Res<()> {
        for _ in 0..=MAX_RETRIES {
            if self.cancelled() {
                return self.xmodem_abort("cancelled");
            }
            self.to_remote(p.to_vec());
            let deadline = Instant::now() + ACK_TIMEOUT;
            while let Some(b) = self.xrecv(deadline.saturating_duration_since(Instant::now()))? {
                match b.iter().find(|x| matches!(**x, ACK | NAK | CAN)) {
                    Some(&ACK) => return Ok(()),
                    Some(&NAK) => break,
                    Some(_) => return Err("cancelled by the remote".into()),
                    None => {}
                }
            }
        }
        self.xmodem_abort("no answer")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::transfer::{Transfer, TransferEvent, TransferReply};
    use crate::session::{Input, Output};
    use std::sync::{Arc, Mutex};
    use tokio::sync::mpsc;

    type Events = Arc<Mutex<Vec<TransferEvent>>>;

    fn setup() -> (Arc<Transfer>, mpsc::UnboundedReceiver<Input>, Events) {
        let (tx, rx) = mpsc::unbounded_channel::<Input>();
        let events = Events::default();
        let ev = events.clone();
        let t = Transfer::new(tx, Arc::new(move |o| {
            if let Output::Transfer(e) = o {
                ev.lock().unwrap().push(e)
            }
        }));
        (t, rx, events)
    }

    /// What we sent to the remote next, waiting up to 5s.
    fn from_us(rx: &mut mpsc::UnboundedReceiver<Input>) -> Vec<u8> {
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            if let Ok(Input::Data(d)) = rx.try_recv() {
                return d;
            }
            std::thread::sleep(Duration::from_millis(2));
        }
        panic!("nothing sent")
    }

    fn ended(events: &Events) -> Option<TransferEvent> {
        for _ in 0..500 {
            if let Some(e) = events.lock().unwrap().iter().find(|e| matches!(e, TransferEvent::End { .. })) {
                return Some(e.clone());
            }
            std::thread::sleep(Duration::from_millis(2));
        }
        None
    }

    #[test]
    fn crc() {
        assert_eq!(crc16(b"123456789"), 0x31c3);
    }

    /// The remote `sx`: we ask with 'C', it sends CRC blocks, one resent after a NAK.
    #[test]
    fn receive() {
        let dir = std::env::temp_dir().join(format!("xm-recv-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (t, mut rx, events) = setup();
        t.reply(TransferReply::XmodemReceive { dir: dir.to_string_lossy().into() });
        assert_eq!(from_us(&mut rx), [CRC]);
        let content: Vec<u8> = (0..300u32).map(|i| i as u8).collect();
        let blocks: Vec<_> = content.chunks(BLOCK).collect();
        let mut broken = packet(1, blocks[0], true);
        broken[10] ^= 1;
        assert!(t.output(broken).is_none());
        assert_eq!(from_us(&mut rx), [NAK]);
        for (i, b) in blocks.iter().enumerate() {
            let _ = t.output(packet(i as u8 + 1, b, true));
            assert_eq!(from_us(&mut rx), [ACK]);
        }
        let _ = t.output(vec![EOT]);
        assert_eq!(from_us(&mut rx), [ACK]);
        assert_eq!(ended(&events), Some(TransferEvent::End { error: None }));
        let file = std::fs::read_dir(&dir).unwrap().next().unwrap().unwrap().path();
        let got = std::fs::read(&file).unwrap();
        assert_eq!(&got[..content.len()], &content[..]);
        assert!(got[content.len()..].iter().all(|b| *b == 0x1a));
        // the terminal gets output again
        assert_eq!(t.output(b"$ ".to_vec()).as_deref(), Some(&b"$ "[..]));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// The remote `rx` in checksum mode: NAK starts it, every block is ACKed.
    #[test]
    fn send() {
        let path = std::env::temp_dir().join(format!("xm-send-{}.bin", std::process::id()));
        let content: Vec<u8> = (0..1000u32).map(|i| (i * 7) as u8).collect();
        std::fs::write(&path, &content).unwrap();
        let (t, mut rx, events) = setup();
        t.reply(TransferReply::XmodemSend { file: path.to_string_lossy().into() });
        let _ = t.output(b"rx: ready\r\n".to_vec());
        let _ = t.output(vec![NAK]);
        let mut got = Vec::new();
        for i in 1u8.. {
            let p = from_us(&mut rx);
            if p == [EOT] {
                break;
            }
            assert_eq!((p[0], p[1], p[2]), (SOH, i, !i));
            assert_eq!(p[3 + BLOCK], checksum(&p[3..3 + BLOCK]));
            got.extend_from_slice(&p[3..3 + BLOCK]);
            let _ = t.output(vec![ACK]);
        }
        let _ = t.output(vec![ACK]);
        assert_eq!(ended(&events), Some(TransferEvent::End { error: None }));
        assert_eq!(&got[..content.len()], &content[..]);
        std::fs::remove_file(&path).unwrap();
    }

    /// `rx` printed its 'C' while the user was picking the file.
    #[test]
    fn send_after_early_request() {
        let path = std::env::temp_dir().join(format!("xm-early-{}.bin", std::process::id()));
        std::fs::write(&path, b"hi").unwrap();
        let (t, mut rx, events) = setup();
        assert_eq!(t.output(b"$ rx f\r\nC".to_vec()).as_deref(), Some(&b"$ rx f\r\nC"[..]));
        t.reply(TransferReply::XmodemSend { file: path.to_string_lossy().into() });
        let p = from_us(&mut rx);
        assert_eq!(p.len(), 3 + BLOCK + 2, "CRC mode");
        let _ = t.output(vec![ACK]);
        assert_eq!(from_us(&mut rx), [EOT]);
        let _ = t.output(vec![ACK]);
        assert_eq!(ended(&events), Some(TransferEvent::End { error: None }));
        std::fs::remove_file(&path).unwrap();
    }

    #[test]
    fn cancel() {
        let dir = std::env::temp_dir().join(format!("xm-cancel-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (t, mut rx, events) = setup();
        t.reply(TransferReply::XmodemReceive { dir: dir.to_string_lossy().into() });
        assert_eq!(from_us(&mut rx), [CRC]);
        t.reply(TransferReply::Cancel);
        assert_eq!(ended(&events), Some(TransferEvent::End { error: Some("cancelled".into()) }));
        assert_eq!(from_us(&mut rx), [CAN; 8]);
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0, "no empty file left");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
