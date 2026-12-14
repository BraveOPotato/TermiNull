//! Serial rx view as hex / dec / bin columns, optionally with an ascii column
//! (electerm app/server/serial-view.js). Keeps the received bytes, so a change
//! of view redraws what came in so far. A line holds 16 bytes (8 for bin); a
//! frame start byte begins a new line, a frame stop byte ends one.
//!
//! ponytail: no byte cursor (arrow keys over the columns); add it when someone
//! inspects long binary dumps in the terminal.

use serde::{Deserialize, Serialize};

const MAX_KEEP: usize = 256 * 1024;
const CUT_AT: usize = MAX_KEEP + MAX_KEEP / 4;

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    #[default]
    Ascii,
    Hex,
    Dec,
    Bin,
}

/// A view change from the UI; absent fields stay. `start` / `stop`:
/// `Some(None)` switches the frame byte off.
#[derive(Deserialize, Default, Debug)]
#[serde(default)]
pub struct ViewChange {
    pub mode: Option<Mode>,
    pub ascii: Option<bool>,
    #[serde(default, deserialize_with = "serde_with_none::deserialize")]
    pub start: Option<Option<u8>>,
    #[serde(default, deserialize_with = "serde_with_none::deserialize")]
    pub stop: Option<Option<u8>>,
}

/// `field: null` -> Some(None), missing -> None (serde's default).
mod serde_with_none {
    use serde::{Deserialize, Deserializer};
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Option<u8>>, D::Error> {
        Ok(Some(Option::<u8>::deserialize(d)?))
    }
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct ViewState {
    pub mode: Mode,
    pub ascii: bool,
    pub start: Option<u8>,
    pub stop: Option<u8>,
}

pub struct SerialView {
    pub mode: Mode,
    pub ascii: bool,
    pub start: Option<u8>,
    pub stop: Option<u8>,
    bytes: Vec<u8>,
    /// line starts (indexes into `bytes`) in hex / dec / bin mode
    starts: Vec<usize>,
    /// ascii framer state
    line_start: bool,
    pending: bool,
}

impl Default for SerialView {
    fn default() -> Self {
        Self { mode: Mode::Ascii, ascii: true, start: None, stop: None, bytes: vec![], starts: vec![0], line_start: true, pending: false }
    }
}

fn cell(mode: Mode, b: u8) -> String {
    match mode {
        Mode::Hex => format!("{b:02X}"),
        Mode::Dec => format!("{b:>3}"),
        Mode::Bin => format!("{b:08b}"),
        Mode::Ascii => String::new(),
    }
}

impl SerialView {
    pub fn state(&self) -> ViewState {
        ViewState { mode: self.mode, ascii: self.ascii, start: self.start, stop: self.stop }
    }

    fn width(&self) -> usize {
        if self.mode == Mode::Bin { 8 } else { 16 }
    }

    fn layout(&mut self) {
        self.starts = vec![0];
        if self.mode != Mode::Ascii {
            self.extend(0);
        }
    }

    fn extend(&mut self, from: usize) {
        let w = self.width();
        for n in from..self.bytes.len() {
            let b = self.bytes[n];
            let first = *self.starts.last().unwrap();
            if Some(b) == self.start && n > first {
                self.starts.push(n);
            }
            let len = n + 1 - *self.starts.last().unwrap();
            if Some(b) == self.stop || len == w {
                self.starts.push(n + 1);
            }
        }
    }

    /// Keep received bytes (every mode). Returns what to show instead of
    /// the data, `None` in ascii mode: show the data (see [`frame`](Self::frame)).
    pub fn record(&mut self, data: &[u8]) -> Option<Vec<u8>> {
        let from = self.bytes.len();
        self.bytes.extend_from_slice(data);
        if self.mode != Mode::Ascii {
            self.extend(from);
        }
        let mut from = from;
        if self.bytes.len() > CUT_AT {
            // cut at a line start, so the lines stay as they are
            let min = self.bytes.len() - MAX_KEEP;
            let cut = self.starts.iter().copied().find(|&s| s >= min).unwrap_or(min);
            self.bytes.drain(..cut);
            self.starts = self.starts.iter().filter(|&&s| s >= cut).map(|s| s - cut).collect();
            if self.starts.first() != Some(&0) {
                self.starts.insert(0, 0);
            }
            from = from.saturating_sub(cut);
        }
        if self.mode == Mode::Ascii {
            return None;
        }
        let line = self.line_of(from);
        Some(format!("\r\x1b[K{}", self.lines(line)).into_bytes())
    }

    /// Ascii mode with frame bytes: a line break before the start byte and
    /// after the stop byte, unless the data has one there already.
    pub fn frame(&mut self, data: Vec<u8>) -> Vec<u8> {
        if self.start.is_none() && self.stop.is_none() {
            return data;
        }
        let mut out = Vec::with_capacity(data.len() + 8);
        for ch in data {
            let eol = ch == b'\r' || ch == b'\n';
            if self.pending && !eol {
                out.extend_from_slice(b"\r\n");
                self.line_start = true;
            }
            self.pending = false;
            if Some(ch) == self.start && !self.line_start {
                out.extend_from_slice(b"\r\n");
            }
            out.push(ch);
            self.line_start = ch == b'\n';
            if Some(ch) == self.stop && !self.line_start {
                self.pending = true;
            }
        }
        out
    }

    /// Apply a change; `Some(redraw)` (clear + everything kept) when it changed.
    pub fn set(&mut self, c: ViewChange) -> Option<Vec<u8>> {
        let before = self.state();
        if let Some(m) = c.mode {
            self.mode = m;
        }
        if let Some(a) = c.ascii {
            self.ascii = a;
        }
        if let Some(s) = c.start {
            self.start = s;
        }
        if let Some(s) = c.stop {
            self.stop = s;
        }
        if before == self.state() {
            return None;
        }
        self.layout();
        let mut out = b"\x1b[H\x1b[2J".to_vec();
        if self.mode == Mode::Ascii {
            // ponytail: redrawn ascii skips the session charset / rx line endings
            self.line_start = true;
            self.pending = false;
            let all = self.bytes.clone();
            out.extend(self.frame(all));
        } else {
            out.extend(self.lines(0).into_bytes());
        }
        Some(out)
    }

    fn line_of(&self, n: usize) -> usize {
        self.starts.partition_point(|&s| s <= n).saturating_sub(1)
    }

    fn render(&self, line: usize) -> String {
        let first = self.starts[line];
        let end = self.starts.get(line + 1).copied().unwrap_or(self.bytes.len());
        let bytes = &self.bytes[first..end];
        let mut s = bytes.iter().map(|&b| cell(self.mode, b)).collect::<Vec<_>>().join(" ");
        if self.ascii {
            let cw = cell(self.mode, 0).len() + 1;
            let used = if bytes.is_empty() { 0 } else { bytes.len() * cw - 1 };
            s += &" ".repeat(self.width() * cw - 1 - used + 2);
            s.extend(bytes.iter().map(|&b| if (0x20..0x7f).contains(&b) { b as char } else { '.' }));
        }
        s
    }

    fn lines(&self, from: usize) -> String {
        (from..self.starts.len()).map(|l| self.render(l)).collect::<Vec<_>>().join("\r\n")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hex_view() {
        let mut v = SerialView::default();
        assert!(v.record(b"AB").is_none());
        let redraw = v.set(ViewChange { mode: Some(Mode::Hex), ..Default::default() }).unwrap();
        let text = String::from_utf8(redraw).unwrap();
        assert!(text.ends_with(&format!("41 42{}AB", " ".repeat(16 * 3 - 1 - 5 + 2))), "{text:?}");
        // the unfinished line is redrawn with the new byte
        let out = String::from_utf8(v.record(b"\x00").unwrap()).unwrap();
        assert!(out.starts_with("\r\x1b[K41 42 00"));
        assert!(out.ends_with("AB."));
        // frame stop byte ends the line
        v.set(ViewChange { stop: Some(Some(0)), ascii: Some(false), ..Default::default() });
        let out = String::from_utf8(v.record(b"C").unwrap()).unwrap();
        assert_eq!(out, "\r\x1b[K43");
    }

    #[test]
    fn ascii_framer() {
        let mut v = SerialView::default();
        v.set(ViewChange { start: Some(Some(b'$')), ..Default::default() });
        assert_eq!(v.frame(b"x$a$b\r\n$c".to_vec()), b"x\r\n$a\r\n$b\r\n$c");
        let c: ViewChange = serde_json::from_str(r#"{"start":null}"#).unwrap();
        assert_eq!(c.start, Some(None));
        let c: ViewChange = serde_json::from_str(r#"{"mode":"bin"}"#).unwrap();
        assert_eq!((c.mode, c.start), (Some(Mode::Bin), None));
    }
}
