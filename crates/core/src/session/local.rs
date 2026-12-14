//! Local shell over a pseudo terminal.

use std::io::{Read, Write};

use portable_pty::{CommandBuilder, PtySize, native_pty_system};
use serde::Deserialize;

use super::{Input, InputRx, Output, Sink};
use crate::{Error, Result};

#[derive(Deserialize, Debug, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct LocalOptions {
    /// Shell executable; empty = platform default.
    pub exec: String,
    pub args: Vec<String>,
    pub cwd: String,
    pub term: String,
    pub cols: u16,
    pub rows: u16,
    pub env: Vec<(String, String)>,
}

pub fn default_shell() -> String {
    if cfg!(windows) {
        "powershell.exe".into()
    } else {
        std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into())
    }
}

fn pty_err(e: impl std::fmt::Display) -> Error {
    Error::Pty(e.to_string())
}

pub fn start(o: LocalOptions, mut rx: InputRx, sink: Sink) -> Result<()> {
    let pair = native_pty_system()
        .openpty(PtySize { rows: o.rows.max(1), cols: o.cols.max(1), ..Default::default() })
        .map_err(pty_err)?;

    let exec = if o.exec.trim().is_empty() { default_shell() } else { o.exec.clone() };
    let mut cmd = CommandBuilder::new(exec);
    cmd.args(&o.args);
    let cwd = if o.cwd.is_empty() { dirs::home_dir() } else { Some(o.cwd.clone().into()) };
    if let Some(cwd) = cwd.filter(|p| p.is_dir()) {
        cmd.cwd(cwd);
    }
    cmd.env("TERM", if o.term.is_empty() { "xterm-256color" } else { &o.term });
    cmd.env("COLORTERM", "truecolor");
    for (k, v) in &o.env {
        cmd.env(k, v);
    }

    let mut child = pair.slave.spawn_command(cmd).map_err(pty_err)?;
    drop(pair.slave);
    let master = pair.master;
    let mut reader = master.try_clone_reader().map_err(pty_err)?;
    let mut writer = master.take_writer().map_err(pty_err)?;
    let mut killer = child.clone_killer();

    // Output: blocking reads on a dedicated thread.
    let out = sink.clone();
    std::thread::spawn(move || {
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => out(Output::Data(buf[..n].to_vec())),
            }
        }
        let _ = child.wait();
        out(Output::Closed(None));
    });

    // Input: also a thread, pty writes can block when the child isn't reading.
    std::thread::spawn(move || {
        while let Some(msg) = rx.blocking_recv() {
            match msg {
                Input::Data(d) => {
                    if writer.write_all(&d).is_err() {
                        break;
                    }
                }
                Input::Resize { cols, rows } => {
                    let _ = master.resize(PtySize { cols, rows, ..Default::default() });
                }
                Input::Close => break,
            }
        }
        let _ = killer.kill();
    });
    Ok(())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    #[test]
    fn runs_command_in_pty() {
        let out = Arc::new(Mutex::new((vec![], false)));
        let o2 = out.clone();
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        let opts = LocalOptions { exec: "/bin/sh".into(), args: vec!["-c".into(), "tty; echo pty-ok".into()], cols: 80, rows: 24, ..Default::default() };
        start(opts, rx, Arc::new(move |o| match o {
            Output::Data(d) => o2.lock().unwrap().0.extend(d),
            Output::Closed(_) => o2.lock().unwrap().1 = true,
            Output::Transfer(_) => {}
        }))
        .unwrap();
        for _ in 0..100 {
            if out.lock().unwrap().1 {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(30));
        }
        let (data, closed) = &*out.lock().unwrap();
        let text = String::from_utf8_lossy(data);
        assert!(closed);
        assert!(text.contains("/dev/pts/") && text.contains("pty-ok"), "{text}");
        drop(tx);
    }
}
