//! Terminal sessions.
//!
//! Every backend (local pty, ssh, telnet, serial) is an *actor*: it runs on its
//! own task/thread, receives [`Input`] messages and reports through a [`Sink`].
//! The UI never touches a backend directly, only a [`SessionHandle`]. Adding a
//! protocol = one new file with a `start(opts, rx, sink)` function and one enum
//! variant in [`SessionOptions`].

pub mod codec;
pub mod local;
pub mod serial;
pub mod serial_view;
pub mod telnet;
pub mod transfer;

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use std::future::Future;
use std::pin::Pin;

use serde::{Deserialize, Serialize};
use tokio::sync::mpsc;

use crate::ssh::{self, SshConn};
use crate::{Error, Result};

pub enum Input {
    Data(Vec<u8>),
    Resize { cols: u16, rows: u16 },
    Close,
}

pub enum Output {
    Data(Vec<u8>),
    /// Session ended; `Some(reason)` when it ended because of an error.
    Closed(Option<String>),
    /// A ZMODEM / XMODEM transfer needs the UI (see [`transfer`]).
    Transfer(transfer::TransferEvent),
}

/// Where a session sends its output. Must be cheap and non-blocking.
pub type Sink = Arc<dyn Fn(Output) + Send + Sync>;
pub type InputRx = mpsc::UnboundedReceiver<Input>;

/// A question for the user: either a form (`prompts`) or, with
/// `mode: "confirm"`, a yes/no on `instructions` (electerm's
/// `session-interactive` event).
#[derive(Serialize, Debug, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct Prompt {
    pub name: String,
    pub instructions: Vec<String>,
    pub prompts: Vec<PromptItem>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mode: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub submit_text: Option<&'static str>,
}

#[derive(Serialize, Debug, Clone)]
pub struct PromptItem {
    pub prompt: String,
    pub echo: bool,
}

/// Asks the user; resolves to one answer per prompt (a confirm resolves to
/// one item). Empty = cancelled.
pub type Prompter = Arc<dyn Fn(Prompt) -> Pin<Box<dyn Future<Output = Vec<String>> + Send>> + Send + Sync>;

#[derive(Deserialize, Debug, Clone)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SessionOptions {
    Local(local::LocalOptions),
    Ssh(Box<ssh::SshOptions>),
    Telnet(telnet::TelnetOptions),
    Serial(serial::SerialOptions),
}

pub struct SessionHandle {
    tx: mpsc::UnboundedSender<Input>,
    /// Typed text -> device bytes (charset, Enter key).
    codec: codec::TxCodec,
    /// Device bytes -> utf-8, shared with the output sink.
    rx_codec: Arc<Mutex<codec::RxCodec>>,
    transfer: Arc<transfer::Transfer>,
    /// Set for ssh sessions so the sftp panel can reuse the connection.
    pub ssh: Option<SshConn>,
    /// Serial sessions: control lines and the rx view.
    serial: Option<Arc<serial::SerialCtl>>,
    /// Straight to the UI (serial view redraws).
    ui: Sink,
}

/// Registry of live sessions, keyed by an id chosen by the UI (the tab id).
#[derive(Default)]
pub struct Sessions {
    map: Mutex<HashMap<String, SessionHandle>>,
}

impl Sessions {
    /// Connects and registers the session. Resolves once the connection is
    /// established (or fails), output then flows to `sink`.
    pub async fn start(&self, id: String, opts: SessionOptions, codec: codec::CodecOptions, sink: Sink, prompter: Prompter) -> Result<()> {
        let (tx, rx) = mpsc::unbounded_channel();
        let rx_codec = Arc::new(Mutex::new(codec::RxCodec::new(&codec)));
        let rc = rx_codec.clone();
        let transfer = transfer::Transfer::new(tx.clone(), sink.clone());
        let zm = transfer.clone();
        let ui = sink.clone();
        // the serial rx view, set once the port is open
        let view: Arc<std::sync::OnceLock<Arc<serial::SerialCtl>>> = Default::default();
        let sv = view.clone();
        // raw bytes -> transfer (may swallow them) -> [serial view] -> charset / line endings -> UI
        let sink: Sink = Arc::new(move |out| match out {
            Output::Data(d) => {
                let Some(d) = zm.output(d) else { return };
                let ctl = sv.get();
                if let Some(shown) = ctl.and_then(|c| c.view.lock().unwrap().record(&d)) {
                    return sink(Output::Data(shown));
                }
                let mut d = {
                    let mut c = rc.lock().unwrap();
                    if c.is_noop() { d } else { c.apply(d) }
                };
                if let Some(c) = ctl {
                    d = c.view.lock().unwrap().frame(d);
                }
                sink(Output::Data(d))
            }
            Output::Closed(r) => {
                zm.closed();
                sink(Output::Closed(r))
            }
            other => sink(other),
        });
        let (mut ssh, mut serial) = (None, None);
        match opts {
            SessionOptions::Local(o) => local::start(o, rx, sink)?,
            SessionOptions::Telnet(o) => telnet::start(o, rx, sink).await?,
            SessionOptions::Serial(o) => {
                let ctl = serial::start(o, rx, sink)?;
                let _ = view.set(ctl.clone());
                serial = Some(ctl);
            }
            SessionOptions::Ssh(o) => {
                let reuse = if o.share_from.is_empty() {
                    None
                } else {
                    Some(self.ssh_conn(&o.share_from).ok_or_else(|| Error::msg("the source session is closed"))?)
                };
                ssh = Some(ssh::start_shell(*o, rx, sink, prompter, reuse).await?)
            }
        };
        let handle = SessionHandle { tx, ssh, serial, ui, codec: codec::TxCodec::new(&codec), rx_codec, transfer };
        if let Some(old) = self.map.lock().unwrap().insert(id, handle) {
            let _ = old.tx.send(Input::Close);
        }
        Ok(())
    }

    fn send(&self, id: &str, input: Input) -> Result<()> {
        let map = self.map.lock().unwrap();
        let h = map.get(id).ok_or_else(|| Error::msg(format!("no session {id}")))?;
        h.tx.send(input).map_err(|_| Error::msg("session closed"))
    }

    /// Typed / pasted text, converted to the session's charset.
    pub fn write(&self, id: &str, text: &str) -> Result<()> {
        let map = self.map.lock().unwrap();
        let h = map.get(id).ok_or_else(|| Error::msg(format!("no session {id}")))?;
        h.tx.send(Input::Data(h.codec.apply(text))).map_err(|_| Error::msg("session closed"))
    }

    /// Raw bytes, as is (xterm binary input, file transfer protocols).
    pub fn write_raw(&self, id: &str, data: Vec<u8>) -> Result<()> {
        self.send(id, Input::Data(data))
    }

    /// Change the session charset both ways without reconnecting.
    pub fn set_encoding(&self, id: &str, label: &str) -> Result<()> {
        let mut map = self.map.lock().unwrap();
        let h = map.get_mut(id).ok_or_else(|| Error::msg(format!("no session {id}")))?;
        h.codec.set_charset(label);
        h.rx_codec.lock().unwrap().set_charset(label);
        Ok(())
    }

    /// The UI's answer to a ZMODEM start, or a cancel.
    pub fn transfer_reply(&self, id: &str, reply: transfer::TransferReply) -> Result<()> {
        let zm = self.map.lock().unwrap().get(id).map(|h| h.transfer.clone()).ok_or_else(|| Error::msg(format!("no session {id}")))?;
        zm.reply(reply);
        Ok(())
    }

    pub fn resize(&self, id: &str, cols: u16, rows: u16) -> Result<()> {
        self.send(id, Input::Resize { cols, rows })
    }

    pub fn close(&self, id: &str) {
        if let Some(h) = self.map.lock().unwrap().remove(id) {
            let _ = h.tx.send(Input::Close);
        }
    }

    /// Serial toolbar: control lines, rx view (blocking, see [`serial::SerialCtl::command`]).
    pub fn serial(&self, id: &str, cmd: serial::SerialCmd) -> Result<serial::SerialState> {
        let (ctl, ui) = {
            let map = self.map.lock().unwrap();
            let h = map.get(id).ok_or_else(|| Error::msg(format!("no session {id}")))?;
            (h.serial.clone().ok_or_else(|| Error::msg("not a serial session"))?, h.ui.clone())
        };
        let (state, redraw) = ctl.command(cmd);
        if let Some(r) = redraw {
            ui(Output::Data(r));
        }
        Ok(state)
    }

    pub fn ssh_conn(&self, id: &str) -> Option<SshConn> {
        self.map.lock().unwrap().get(id).and_then(|h| h.ssh.clone())
    }
}
