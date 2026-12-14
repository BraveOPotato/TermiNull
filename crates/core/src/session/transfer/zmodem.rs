//! ZMODEM (`rz` / `sz` on the remote side), using the caller-driven `zmodem2` crate.

use std::io::{Read, Seek, SeekFrom, Write};
use std::fs::File;
use std::path::{Path, PathBuf};

use zmodem2::{Action, Event, FileInfo, Position, Receiver, Sender};

use super::{safe_name, unique_path, Current, Io, Res};

/// What a state machine asked for, copied out so it can be answered.
enum Step {
    Wire(Vec<u8>),
    Read { offset: u32, max_len: usize },
    Write(Vec<u8>),
    Started(String, u64),
    FileDone,
    SessionDone,
    Aborted,
    Idle,
}

fn step(a: Action<'_>) -> Step {
    match a {
        Action::WriteWire(b) => Step::Wire(b.to_vec()),
        Action::ReadFile { offset, max_len } => Step::Read { offset: offset.get(), max_len },
        Action::WriteFile(b) => Step::Write(b.to_vec()),
        Action::Event(Event::FileStarted(i)) => {
            Step::Started(String::from_utf8_lossy(i.name).into_owned(), u64::from(i.size.map_or(0, Position::get)))
        }
        Action::Event(Event::FileCompleted) => Step::FileDone,
        Action::Event(Event::SessionCompleted) => Step::SessionDone,
        Action::Event(Event::Aborted) => Step::Aborted,
        _ => Step::Idle,
    }
}

impl Io<'_> {
    pub(super) fn zmodem_receive(&mut self, dir: &Path) -> Res<()> {
        let mut z = Receiver::with_flow_control(0, true).map_err(|e| e.to_string())?;
        let (mut input, mut off, mut ticks) = (Vec::<u8>::new(), 0, 0);
        let mut cur: Option<Current> = None;
        let mut failure: Option<String> = None;
        let mut done = false;
        loop {
            if self.cancelled() {
                failure = Some("cancelled".into());
                let _ = z.abort();
            }
            match step(z.poll()) {
                Step::Wire(b) => {
                    let n = b.len();
                    self.to_remote(b);
                    z.wire_written(n);
                }
                Step::Write(b) => {
                    let c = cur.as_mut().ok_or("data without a file")?;
                    if let Err(e) = c.file.write_all(&b) {
                        failure = Some(e.to_string());
                        let _ = z.abort();
                        continue;
                    }
                    c.done += b.len() as u64;
                    let c = cur.take().unwrap();
                    self.progress(&c, false);
                    cur = Some(c);
                    z.file_written(b.len()).map_err(|e| e.to_string())?;
                }
                Step::Started(name, size) => {
                    let name = safe_name(&name);
                    let path = unique_path(dir, &name);
                    match File::create(&path) {
                        Ok(file) => cur = Some(Current { file, name, path, size, done: 0 }),
                        Err(e) => {
                            failure = Some(format!("{}: {e}", path.display()));
                            let _ = z.abort();
                        }
                    }
                }
                Step::FileDone => {
                    if let Some(c) = cur.take() {
                        self.progress(&c, true);
                    }
                }
                // the closing ZFIN / "OO" may still be queued: send it first
                Step::SessionDone => done = true,
                Step::Aborted => return Err(failure.unwrap_or_else(|| "aborted".into())),
                Step::Read { .. } => {}
                Step::Idle => {
                    if done {
                        return Ok(());
                    }
                    if off < input.len() {
                        match z.submit_wire(&input[off..]) {
                            Ok(n) => off += n,
                            Err(e) => {
                                failure = Some(e.to_string());
                                let _ = z.abort();
                            }
                        }
                        if off >= input.len() {
                            input.clear();
                            off = 0;
                        }
                        continue;
                    }
                    match self.wait(&mut ticks) {
                        Ok(Some(b)) => input.extend_from_slice(&b),
                        Ok(None) => {
                            let _ = z.timeout();
                        }
                        Err(e) => {
                            failure = Some(e);
                            let _ = z.abort();
                        }
                    }
                }
            }
        }
    }

    pub(super) fn zmodem_send(&mut self, files: Vec<PathBuf>) -> Res<()> {
        if files.is_empty() {
            return Err("no files".into());
        }
        let mut z = Sender::new().map_err(|e| e.to_string())?;
        z.set_streaming_window(usize::MAX);
        let (mut input, mut off, mut ticks) = (Vec::<u8>::new(), 0, 0);
        let mut next = 0; // index of the file to offer next
        let mut want_next = true;
        let mut cur: Option<Current> = None;
        let mut failure: Option<String> = None;
        let mut done = false;
        let mut buf = Vec::new();
        loop {
            if self.cancelled() {
                failure = Some("cancelled".into());
                want_next = false;
                z.abort();
            }
            if want_next && cur.is_none() && next < files.len() {
                match self.open(&files[next]) {
                    Ok(c) => cur = Some(c),
                    Err(e) => {
                        failure = Some(e);
                        want_next = false;
                        z.abort();
                    }
                }
            }
            if want_next {
                let r = match &cur {
                    Some(c) => z.start_file(FileInfo::new(c.name.as_bytes(), Some(Position::new(c.size as u32)))),
                    None => z.finish(),
                };
                match r {
                    Ok(()) => {
                        want_next = false;
                        if cur.is_some() {
                            next += 1;
                        }
                    }
                    Err(zmodem2::Error::Backpressure) => {}
                    Err(e) => {
                        failure = Some(e.to_string());
                        want_next = false;
                        z.abort();
                    }
                }
            }
            match step(z.poll()) {
                Step::Wire(b) => {
                    let n = b.len();
                    self.to_remote(b);
                    z.wire_written(n);
                }
                Step::Read { offset, max_len } => {
                    let c = cur.as_mut().ok_or("read without a file")?;
                    buf.resize(max_len, 0);
                    let n = c
                        .file
                        .seek(SeekFrom::Start(u64::from(offset)))
                        .and_then(|_| c.file.read(&mut buf))
                        .map_err(|e| e.to_string())?;
                    c.done = u64::from(offset) + n as u64;
                    let c = cur.take().unwrap();
                    self.progress(&c, false);
                    cur = Some(c);
                    z.submit_file(&buf[..n]).map_err(|e| e.to_string())?;
                }
                Step::FileDone => {
                    if let Some(mut c) = cur.take() {
                        c.done = c.size;
                        self.progress(&c, true);
                    }
                    want_next = true;
                }
                // the closing ZFIN / "OO" may still be queued: send it first
                Step::SessionDone => done = true,
                Step::Aborted => return Err(failure.unwrap_or_else(|| "aborted".into())),
                Step::Write(_) | Step::Started(..) => {}
                Step::Idle => {
                    if done {
                        return Ok(());
                    }
                    if off < input.len() {
                        match z.submit_wire(&input[off..]) {
                            Ok(n) => off += n,
                            Err(e) => {
                                failure = Some(e.to_string());
                                z.abort();
                            }
                        }
                        if off >= input.len() {
                            input.clear();
                            off = 0;
                        }
                        continue;
                    }
                    match self.wait(&mut ticks) {
                        Ok(Some(b)) => input.extend_from_slice(&b),
                        Ok(None) => {
                            let _ = z.timeout();
                        }
                        Err(e) => {
                            failure = Some(e);
                            z.abort();
                        }
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::transfer::*;
    use crate::session::{Input, Output};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};
    use tokio::sync::mpsc;

    /// A remote `sz` played by zmodem2's Sender: we detect it, receive into a temp dir.
    #[test]
    fn receive_from_remote_sz() {
        let dir = std::env::temp_dir().join(format!("zm-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let content: Vec<u8> = (0..100_000u32).map(|i| (i * 7 % 251) as u8).collect();

        let (remote_tx, mut remote_rx) = mpsc::unbounded_channel::<Input>();
        let events = Arc::new(Mutex::new(Vec::<TransferEvent>::new()));
        let ev = events.clone();
        let zm = Transfer::new(remote_tx, Arc::new(move |o| {
            if let Output::Transfer(e) = o {
                ev.lock().unwrap().push(e)
            }
        }));

        // the peer: prints a banner, then speaks zmodem
        let mut peer = Sender::new().unwrap();
        peer.start_file(FileInfo::new(b"../evil/data.bin", Some(Position::new(content.len() as u32)))).unwrap();
        let shown = zm.output(b"hello ".to_vec());
        assert_eq!(shown.as_deref(), Some(&b"hello "[..]));
        let mut finished = false;
        let mut started = false;
        let deadline = Instant::now() + Duration::from_secs(20);
        while Instant::now() < deadline {
            match step(peer.poll()) {
                Step::Wire(b) => {
                    let n = b.len();
                    let _ = zm.output(b);
                    peer.wire_written(n);
                }
                Step::Read { offset, max_len } => {
                    let end = (offset as usize + max_len).min(content.len());
                    peer.submit_file(&content[offset as usize..end]).unwrap();
                }
                Step::FileDone if !finished => {
                    finished = true;
                    peer.finish().unwrap();
                }
                Step::SessionDone => break,
                _ => {
                    if !started && events.lock().unwrap().contains(&TransferEvent::Start { receive: true, protocol: "zmodem" }) {
                        started = true;
                        zm.reply(TransferReply::Receive { dir: dir.to_string_lossy().into() });
                    }
                    match remote_rx.try_recv() {
                        Ok(Input::Data(d)) => {
                            peer.submit_wire(&d).unwrap();
                        }
                        _ => std::thread::sleep(Duration::from_millis(2)),
                    }
                }
            }
        }
        // the worker reports End shortly after the peer is done
        for _ in 0..200 {
            if events.lock().unwrap().iter().any(|e| matches!(e, TransferEvent::End { .. })) {
                break;
            }
            while let Ok(Input::Data(d)) = remote_rx.try_recv() {
                let _ = peer.submit_wire(&d);
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        let evs = events.lock().unwrap().clone();
        assert!(evs.contains(&TransferEvent::End { error: None }), "{evs:?}");
        assert_eq!(std::fs::read(dir.join("data.bin")).unwrap(), content);
        // back to the terminal afterwards
        assert_eq!(zm.output(b"$ ".to_vec()).as_deref(), Some(&b"$ "[..]));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// A remote `rz` played by zmodem2's Receiver: we detect it and send a file.
    #[test]
    fn send_to_remote_rz() {
        let path = std::env::temp_dir().join(format!("zm-send-{}.bin", std::process::id()));
        let content: Vec<u8> = (0..70_000u32).map(|i| (i * 13 % 253) as u8).collect();
        std::fs::write(&path, &content).unwrap();

        let (remote_tx, mut remote_rx) = mpsc::unbounded_channel::<Input>();
        let events = Arc::new(Mutex::new(Vec::<TransferEvent>::new()));
        let ev = events.clone();
        let zm = Transfer::new(remote_tx, Arc::new(move |o| {
            if let Output::Transfer(e) = o {
                ev.lock().unwrap().push(e)
            }
        }));
        let mut peer = Receiver::new().unwrap();
        let (mut got, mut name, mut started, mut peer_done) = (Vec::new(), String::new(), false, false);
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline {
            match step(peer.poll()) {
                Step::Wire(b) => {
                    let n = b.len();
                    let _ = zm.output(b);
                    peer.wire_written(n);
                }
                Step::Write(b) => {
                    got.extend_from_slice(&b);
                    peer.file_written(b.len()).unwrap();
                }
                Step::Started(n, _) => name = n,
                Step::SessionDone => peer_done = true,
                _ => {
                    if !started && events.lock().unwrap().contains(&TransferEvent::Start { receive: false, protocol: "zmodem" }) {
                        started = true;
                        zm.reply(TransferReply::Send { files: vec![path.to_string_lossy().into()] });
                    }
                    if peer_done && events.lock().unwrap().iter().any(|e| matches!(e, TransferEvent::End { .. })) {
                        break;
                    }
                    match remote_rx.try_recv() {
                        Ok(Input::Data(d)) => {
                            peer.submit_wire(&d).unwrap();
                        }
                        _ => std::thread::sleep(Duration::from_millis(2)),
                    }
                }
            }
        }
        let evs = events.lock().unwrap().clone();
        assert!(evs.contains(&TransferEvent::End { error: None }), "{evs:?}");
        assert_eq!(name, path.file_name().unwrap().to_string_lossy());
        assert_eq!(got, content);
        std::fs::remove_file(&path).unwrap();
    }
}
