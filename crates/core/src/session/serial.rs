//! Serial port sessions.

use std::io::{Read, Write};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serialport::{DataBits, FlowControl, Parity, StopBits};

use super::serial_view::{SerialView, ViewChange, ViewState};
use super::{Input, InputRx, Output, Sink};
use std::sync::{Arc, Mutex};
use crate::Result;

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase", default)]
pub struct SerialOptions {
    pub path: String,
    pub baud_rate: u32,
    pub data_bits: u8,
    pub stop_bits: u8,
    /// none | even | odd
    pub parity: String,
    pub rtscts: bool,
    /// xon / xoff / xany all mean software flow control here.
    pub xon: bool,
    pub xoff: bool,
    pub xany: bool,
}

impl Default for SerialOptions {
    fn default() -> Self {
        Self {
            path: String::new(),
            baud_rate: 9600,
            data_bits: 8,
            stop_bits: 1,
            parity: "none".into(),
            rtscts: false,
            xon: false,
            xoff: false,
            xany: false,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortInfo {
    pub path: String,
    pub manufacturer: Option<String>,
}

pub fn list_ports() -> Vec<PortInfo> {
    serialport::available_ports()
        .unwrap_or_default()
        .into_iter()
        .map(|p| PortInfo {
            path: p.port_name,
            manufacturer: match p.port_type {
                serialport::SerialPortType::UsbPort(u) => u.manufacturer,
                _ => None,
            },
        })
        .collect()
}

pub fn start(o: SerialOptions, mut rx: InputRx, sink: Sink) -> Result<Arc<SerialCtl>> {
    let mut port = serialport::new(&o.path, o.baud_rate)
        .data_bits(match o.data_bits {
            5 => DataBits::Five,
            6 => DataBits::Six,
            7 => DataBits::Seven,
            _ => DataBits::Eight,
        })
        .stop_bits(if o.stop_bits == 2 { StopBits::Two } else { StopBits::One })
        .parity(match o.parity.as_str() {
            "even" => Parity::Even,
            "odd" => Parity::Odd,
            // ponytail: mark / space parity aren't in the serialport crate
            _ => Parity::None,
        })
        .flow_control(if o.rtscts {
            FlowControl::Hardware
        } else if o.xon || o.xoff || o.xany {
            FlowControl::Software
        } else {
            FlowControl::None
        })
        .timeout(Duration::from_millis(100))
        .open()?;
    let mut writer = port.try_clone()?;
    let mut ctl_port = port.try_clone()?;
    // electerm asserts both on open; the os may have opened the port otherwise
    // (with rtscts the driver owns rts and may refuse: the session still works)
    let _ = ctl_port.write_data_terminal_ready(true);
    let _ = ctl_port.write_request_to_send(true);
    let ctl = Arc::new(SerialCtl {
        port: Mutex::new(ctl_port),
        lines: Mutex::new((true, true)),
        view: Mutex::new(SerialView::default()),
    });
    let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));

    let (out, stop2) = (sink.clone(), stop.clone());
    std::thread::spawn(move || {
        let mut buf = vec![0u8; 8192];
        let reason = loop {
            if stop2.load(std::sync::atomic::Ordering::Relaxed) {
                break None;
            }
            match port.read(&mut buf) {
                Ok(0) => {}
                Ok(n) => out(Output::Data(buf[..n].to_vec())),
                Err(e) if e.kind() == std::io::ErrorKind::TimedOut => {}
                Err(e) => break Some(e.to_string()),
            }
        };
        out(Output::Closed(reason));
    });

    std::thread::spawn(move || {
        while let Some(msg) = rx.blocking_recv() {
            match msg {
                Input::Data(d) => {
                    if writer.write_all(&d).is_err() {
                        break;
                    }
                }
                Input::Resize { .. } => {}
                Input::Close => break,
            }
        }
        stop.store(true, std::sync::atomic::Ordering::Relaxed);
    });
    Ok(ctl)
}

/// Serial controls of the session toolbar (electerm TerminalSerial.serialEvent).
pub struct SerialCtl {
    port: Mutex<Box<dyn serialport::SerialPort>>,
    /// dtr, rts as last set (the port can't report them)
    lines: Mutex<(bool, bool)>,
    pub view: Mutex<SerialView>,
}

#[derive(Deserialize, Debug)]
#[serde(tag = "cmd", rename_all = "camelCase")]
pub enum SerialCmd {
    /// `brk: true` is a pulse: a break left on would silence the port
    Set { dtr: Option<bool>, rts: Option<bool>, #[serde(default)] brk: bool },
    View(ViewChange),
    Get,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SerialState {
    pub dtr: bool,
    pub rts: bool,
    pub cts: bool,
    pub dsr: bool,
    pub dcd: bool,
    #[serde(flatten)]
    pub view: ViewState,
    pub error: Option<String>,
}

impl SerialCtl {
    /// Run a command (blocking: a break holds the line for 250ms). A view
    /// change returns the redraw for the terminal.
    pub fn command(&self, cmd: SerialCmd) -> (SerialState, Option<Vec<u8>>) {
        let mut error = None;
        let mut redraw = None;
        match cmd {
            SerialCmd::Set { dtr, rts, brk } => {
                let mut l = self.lines.lock().unwrap();
                let mut p = self.port.lock().unwrap();
                let r = (|| -> serialport::Result<()> {
                    if let Some(v) = dtr {
                        p.write_data_terminal_ready(v)?;
                        l.0 = v;
                    }
                    if let Some(v) = rts {
                        p.write_request_to_send(v)?;
                        l.1 = v;
                    }
                    if brk {
                        p.set_break()?;
                        std::thread::sleep(Duration::from_millis(250));
                        p.clear_break()?;
                    }
                    Ok(())
                })();
                error = r.err().map(|e| e.to_string());
            }
            SerialCmd::View(c) => redraw = self.view.lock().unwrap().set(c),
            SerialCmd::Get => {}
        }
        let (dtr, rts) = *self.lines.lock().unwrap();
        let mut p = self.port.lock().unwrap();
        let mut read = |f: &mut dyn FnMut(&mut Box<dyn serialport::SerialPort>) -> serialport::Result<bool>| {
            f(&mut p).unwrap_or_else(|e| {
                error.get_or_insert(e.to_string());
                false
            })
        };
        let cts = read(&mut |p| p.read_clear_to_send());
        let dsr = read(&mut |p| p.read_data_set_ready());
        let dcd = read(&mut |p| p.read_carrier_detect());
        let view = self.view.lock().unwrap().state();
        (SerialState { dtr, rts, cts, dsr, dcd, view, error }, redraw)
    }
}
