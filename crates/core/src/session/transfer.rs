//! File transfers inside a terminal session (electerm app/server/zmodem.js,
//! trzsz.js, xmodem.js): ZMODEM ([`zmodem`], started by the remote `rz` /
//! `sz`), trzsz ([`trzsz`], by `trz` / `tsz`) and XMODEM ([`xmodem`],
//! started from the UI, e.g. for a serial device).
//!
//! The session output passes through [`Transfer::output`]. A ZMODEM header
//! (`**` ZDLE `B0` + `0` = remote `sz`, + `1` = remote `rz`) or a trzsz
//! trigger stops the terminal output and asks the UI for a folder / files
//! ([`TransferEvent::Start`]).
//! The answer ([`TransferReply`]) starts a worker thread that owns the protocol:
//! wire bytes from the remote go to it through a channel, its replies go
//! straight to the session input, progress goes to the UI. When it ends,
//! output flows to the terminal again.

mod trzsz;
mod xmodem;
mod zmodem;

use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self as std_mpsc, RecvTimeoutError};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tokio::sync::mpsc;

use super::{Input, Output, Sink};

const HEADER: &[u8] = b"**\x18B0";
/// 8 CAN + "B" covers peers that want 5 or 8 (electerm's CANCEL_SEQUENCE).
const CANCEL: &[u8] = b"\x18\x18\x18\x18\x18\x18\x18\x18B";
/// Output held while the user picks a folder / files; past this the peer is assumed dead.
const MAX_PENDING: usize = 4 << 20;
/// A quiet wire this long nudges the state machine; this many in a row gives up.
const TICK: Duration = Duration::from_secs(5);
const MAX_TICKS: u32 = 12;
const PROGRESS_EVERY: Duration = Duration::from_millis(200);

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "event", rename_all = "camelCase")]
pub enum TransferEvent {
    /// Remote `sz` / `tsz` (`receive: true`, pick a folder) or `rz` / `trz` (pick files).
    Start { receive: bool, protocol: &'static str },
    /// Per file; `path` is the local file.
    Progress { name: String, path: String, size: u64, done: u64, complete: bool },
    /// Session over; `error` when it failed or was cancelled.
    End { error: Option<String> },
}

#[derive(Deserialize, Debug, Clone)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum TransferReply {
    Receive { dir: String },
    Send { files: Vec<String> },
    /// XMODEM: the remote is already sending (`sx`) / waiting (`rx`).
    XmodemReceive { dir: String },
    XmodemSend { file: String },
    Cancel,
}

enum Msg {
    Wire(Vec<u8>),
    Cancel,
}

enum State {
    /// `tail`: last bytes shown, so a header split across reads is still found.
    /// `eat_oo`: right after a transfer the peer's closing "OO" and stray
    /// headers (a cancelled `sz` still sends ZFIN) may arrive; they are dropped.
    Idle { tail: Vec<u8>, eat_oo: Option<Instant> },
    Waiting { trzsz: bool, receive: bool, buf: Vec<u8> },
    Active(std_mpsc::Sender<Msg>),
}

pub struct Transfer {
    state: Mutex<State>,
    remote: mpsc::UnboundedSender<Input>,
    ui: Sink,
    /// Checked every step: a queued `Msg::Cancel` would wait behind the wire backlog.
    cancel: AtomicBool,
}

impl Transfer {
    pub fn new(remote: mpsc::UnboundedSender<Input>, ui: Sink) -> Arc<Self> {
        Arc::new(Self { state: Mutex::new(State::Idle { tail: vec![], eat_oo: None }), remote, ui, cancel: AtomicBool::new(false) })
    }

    fn idle(eat_oo: bool) -> State {
        State::Idle { tail: vec![], eat_oo: eat_oo.then(Instant::now) }
    }

    /// Session output in; what the terminal should show out.
    pub fn output(&self, mut data: Vec<u8>) -> Option<Vec<u8>> {
        let mut st = self.state.lock().unwrap();
        match &mut *st {
            State::Active(tx) => {
                let _ = tx.send(Msg::Wire(data));
                None
            }
            State::Waiting { buf, .. } => {
                buf.extend_from_slice(&data);
                if buf.len() > MAX_PENDING {
                    *st = Self::idle(false);
                    drop(st);
                    let _ = self.remote.send(Input::Data(CANCEL.to_vec()));
                    (self.ui)(Output::Transfer(TransferEvent::End { error: Some("no answer".into()) }));
                }
                None
            }
            State::Idle { tail, eat_oo } => {
                match eat_oo {
                    Some(t) if t.elapsed() < Duration::from_secs(10) => {
                        let (rest, zfin) = strip_leftovers(data);
                        data = rest;
                        if zfin {
                            // a cancelled sender still says goodbye: answer, so it exits now
                            let _ = self.remote.send(Input::Data(ZFIN.to_vec()));
                        }
                        if data.starts_with(b"OO") {
                            data.drain(..2);
                            *eat_oo = None;
                        }
                    }
                    _ => *eat_oo = None,
                }
                // a header / trigger may straddle two reads: the last shown bytes count too
                let shown = tail.len();
                let mut joined = std::mem::take(tail);
                joined.extend_from_slice(&data);
                let zmodem = joined
                    .windows(HEADER.len() + 1)
                    .position(|w| w.starts_with(HEADER) && (w[5] == b'0' || w[5] == b'1'))
                    .filter(|p| p + HEADER.len() + 1 > shown);
                // the protocol starts at the header (ZMODEM) / after the trigger (trzsz)
                let (start, from, receive, trzsz) = match (zmodem, trzsz::find_trigger(&joined).filter(|t| t.1 > shown)) {
                    (Some(p), _) => (p, p, if joined[p + 5] == b'0' { b'S' } else { b'R' }, false),
                    (None, Some((start, end, mode))) => (start, end, mode, true),
                    (None, None) => {
                        keep_tail(tail, &joined);
                        return Some(data);
                    }
                };
                let show = joined[shown.min(start)..start].to_vec();
                let receive = receive == b'S';
                let dirs = trzsz && !receive && start_mode_is_dir(&joined[start..from]);
                *st = State::Waiting { trzsz, receive, buf: joined[from..].to_vec() };
                drop(st);
                let protocol = if dirs { "trzsz-dir" } else if trzsz { "trzsz" } else { "zmodem" };
                (self.ui)(Output::Transfer(TransferEvent::Start { receive, protocol }));
                Some(show)
            }
        }
    }

    /// The UI's answer to [`TransferEvent::Start`], or a cancel at any time.
    pub fn reply(self: &Arc<Self>, reply: TransferReply) {
        let mut st = self.state.lock().unwrap();
        if let TransferReply::Cancel = reply {
            match std::mem::replace(&mut *st, Self::idle(false)) {
                State::Active(tx) => {
                    *st = State::Active(tx.clone());
                    self.cancel.store(true, Ordering::Relaxed);
                    let _ = tx.send(Msg::Cancel);
                }
                State::Waiting { trzsz, .. } => {
                    let bye = if trzsz { trzsz::action(false) } else { CANCEL.to_vec() };
                    let _ = self.remote.send(Input::Data(bye));
                    (self.ui)(Output::Transfer(TransferEvent::End { error: Some("cancelled".into()) }));
                }
                idle => *st = idle,
            }
            return;
        }
        let xmodem = matches!(reply, TransferReply::XmodemReceive { .. } | TransferReply::XmodemSend { .. });
        let (trzsz, receive, buf) = match std::mem::replace(&mut *st, Self::idle(false)) {
            State::Waiting { trzsz, receive, buf } if !xmodem => (trzsz, receive, buf),
            // the remote may already have asked ('C' / NAK) before the user picked a file
            State::Idle { tail, .. } if xmodem => (false, false, tail),
            other => {
                *st = other;
                return;
            }
        };
        let (tx, rx) = std_mpsc::channel();
        let _ = tx.send(Msg::Wire(buf));
        *st = State::Active(tx);
        self.cancel.store(false, Ordering::Relaxed);
        drop(st);
        let me = self.clone();
        std::thread::spawn(move || {
            let mut io = Io { me: &me, rx, last_progress: Instant::now() };
            let res = match reply {
                TransferReply::Receive { dir } if receive && trzsz => io.trzsz_download(Path::new(&dir)),
                TransferReply::Send { files } if !receive && trzsz => io.trzsz_upload(files.iter().map(PathBuf::from).collect()),
                TransferReply::Receive { dir } if receive => io.zmodem_receive(Path::new(&dir)),
                TransferReply::Send { files } if !receive => io.zmodem_send(files.iter().map(PathBuf::from).collect()),
                TransferReply::XmodemReceive { dir } => io.xmodem_receive(Path::new(&dir)),
                TransferReply::XmodemSend { file } => io.xmodem_send(Path::new(&file)),
                _ => Err("wrong direction".into()),
            };
            *me.state.lock().unwrap() = Self::idle(true);
            (me.ui)(Output::Transfer(TransferEvent::End { error: res.err() }));
        });
    }

    /// The session ended: stop any transfer.
    pub fn closed(self: &Arc<Self>) {
        if !matches!(*self.state.lock().unwrap(), State::Idle { .. }) {
            self.reply(TransferReply::Cancel);
        }
    }
}

const ZFIN: &[u8] = b"**\x18B0800000000022d\r\x8a";

/// Drop ZMODEM hex headers other than a new session's ZRQINIT / ZRINIT;
/// also says whether a ZFIN was among them.
fn strip_leftovers(mut data: Vec<u8>) -> (Vec<u8>, bool) {
    let (mut from, mut zfin) = (0, false);
    while let Some(p) = data[from..].windows(4).position(|w| w == b"**\x18B").map(|p| p + from) {
        let kind = data.get(p + 4..p + 6);
        if kind == Some(b"00") || kind == Some(b"01") {
            from = p + 4;
            continue;
        }
        zfin |= kind == Some(b"08");
        let mut end = (p + 4 + 14).min(data.len());
        while end < data.len() && matches!(data[end], b'\r' | b'\n' | 0x8a | 0x8d | 0x11) {
            end += 1;
        }
        data.drain(p..end);
        from = p;
    }
    (data, zfin)
}

/// `::TRZSZ:TRANSFER:D:` = the remote takes folders
fn start_mode_is_dir(trigger: &[u8]) -> bool {
    trigger.get(17) == Some(&b'D')
}

/// Longer than a trzsz trigger, so one split across reads is still found.
const TAIL: usize = 64;

fn keep_tail(tail: &mut Vec<u8>, data: &[u8]) {
    tail.clear();
    tail.extend_from_slice(&data[data.len().saturating_sub(TAIL)..]);
}

type Res<T> = std::result::Result<T, String>;

struct Io<'a> {
    me: &'a Arc<Transfer>,
    rx: std_mpsc::Receiver<Msg>,
    last_progress: Instant,
}

struct Current {
    file: File,
    name: String,
    path: PathBuf,
    size: u64,
    done: u64,
}

impl Io<'_> {
    fn cancelled(&self) -> bool {
        self.me.cancel.swap(false, Ordering::Relaxed)
    }

    fn to_remote(&self, b: Vec<u8>) {
        let _ = self.me.remote.send(Input::Data(b));
    }

    fn progress(&mut self, c: &Current, complete: bool) {
        if complete || self.last_progress.elapsed() >= PROGRESS_EVERY {
            self.last_progress = Instant::now();
            (self.me.ui)(Output::Transfer(TransferEvent::Progress {
                name: c.name.clone(),
                path: c.path.to_string_lossy().into_owned(),
                size: c.size,
                done: c.done,
                complete,
            }));
        }
    }

    /// Next wire input within `timeout`; `Ok(None)` = quiet; Err = cancelled / session gone.
    fn recv(&self, timeout: Duration) -> Res<Option<Vec<u8>>> {
        match self.rx.recv_timeout(timeout) {
            Ok(Msg::Wire(b)) => Ok(Some(b)),
            Ok(Msg::Cancel) => Err("cancelled".into()),
            Err(RecvTimeoutError::Timeout) => Ok(None),
            Err(RecvTimeoutError::Disconnected) => Err("closed".into()),
        }
    }

    /// [`Self::recv`] in ticks; `Ok(None)` = quiet for a tick, too many in a row = Err.
    fn wait(&self, ticks: &mut u32) -> Res<Option<Vec<u8>>> {
        let got = self.recv(TICK)?;
        *ticks = if got.is_some() { 0 } else { *ticks + 1 };
        if *ticks >= MAX_TICKS { Err("timeout".into()) } else { Ok(got) }
    }

    fn open(&self, p: &Path) -> Res<Current> {
        let file = File::open(p).map_err(|e| format!("{}: {e}", p.display()))?;
        let size = file.metadata().map_err(|e| e.to_string())?.len();
        if size > u64::from(u32::MAX) {
            return Err(format!("{}: larger than 4 GiB", p.display()));
        }
        let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        Ok(Current { file, name, path: p.to_path_buf(), size, done: 0 })
    }
}

/// The sender's name, reduced to a plain file name.
fn safe_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    let clean: String = base.chars().filter(|c| !c.is_control() && !matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|')).collect();
    if clean.is_empty() || clean == "." || clean == ".." { "file".into() } else { clean }
}

/// `dir/name`, or `dir/name.1`, `.2`... when taken.
fn unique_path(dir: &Path, name: &str) -> PathBuf {
    let p = dir.join(name);
    if !p.exists() {
        return p;
    }
    (1..).map(|i| dir.join(format!("{name}.{i}"))).find(|p| !p.exists()).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn leftovers() {
        let d = [ZFIN, ZFIN, b"OO$ "].concat();
        assert_eq!(strip_leftovers(d), (b"OO$ ".to_vec(), true));
        let d = [b"x", &b"**\x18B00000000000000\r\n"[..]].concat();
        assert_eq!(strip_leftovers(d.clone()), (d, false));
    }

    #[test]
    fn names() {
        assert_eq!(safe_name("../../etc/passwd"), "passwd");
        assert_eq!(safe_name(".."), "file");
        assert_eq!(safe_name("a\u{1b}b.txt"), "ab.txt");
    }
}
