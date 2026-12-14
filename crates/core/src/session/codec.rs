//! Byte-stream transforms every session can opt into, applied between the
//! backend and the UI: charset (`encode`) and line-ending conversion
//! (`txLineEnding` / `rxLineEnding`, for serial and telnet).

use encoding_rs::{Decoder, Encoding, UTF_8};
use serde::Deserialize;

#[derive(Deserialize, Debug, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct CodecOptions {
    /// Remote charset label (`gbk`, `big5`, `shift-jis`, ...). Empty = utf-8.
    pub encode: String,
    /// What Enter sends: `\r` (default), `\n`, `\r\n`.
    pub tx_line_ending: String,
    /// `none` (default), `lf_to_crlf`, `cr_to_crlf`.
    pub rx_line_ending: String,
}

/// Output side: device bytes -> utf-8 for xterm.
pub struct RxCodec {
    decoder: Option<Decoder>,
    mode: Rx,
    /// lf_to_crlf: last byte was CR. cr_to_crlf: inside a CR run.
    flag: bool,
}

#[derive(PartialEq)]
enum Rx {
    None,
    LfToCrlf,
    CrToCrlf,
}

impl RxCodec {
    pub fn new(o: &CodecOptions) -> Self {
        let enc = charset(&o.encode);
        Self {
            decoder: (enc != UTF_8).then(|| enc.new_decoder_without_bom_handling()),
            mode: match o.rx_line_ending.as_str() {
                "lf_to_crlf" => Rx::LfToCrlf,
                "cr_to_crlf" => Rx::CrToCrlf,
                _ => Rx::None,
            },
            flag: false,
        }
    }

    /// Switch the charset mid-session (footer encoding switch).
    pub fn set_charset(&mut self, label: &str) {
        let enc = charset(label);
        self.decoder = (enc != UTF_8).then(|| enc.new_decoder_without_bom_handling());
    }

    pub fn is_noop(&self) -> bool {
        self.decoder.is_none() && self.mode == Rx::None
    }

    pub fn apply(&mut self, data: Vec<u8>) -> Vec<u8> {
        let data = match &mut self.decoder {
            Some(d) => {
                let mut s = String::with_capacity(d.max_utf8_buffer_length(data.len()).unwrap_or(data.len() * 3));
                let _ = d.decode_to_string(&data, &mut s, false);
                s.into_bytes()
            }
            None => data,
        };
        match self.mode {
            Rx::None => data,
            Rx::LfToCrlf => {
                let mut out = Vec::with_capacity(data.len() + 8);
                for b in data {
                    if b == b'\n' && !self.flag {
                        out.push(b'\r');
                    }
                    self.flag = b == b'\r';
                    out.push(b);
                }
                out
            }
            Rx::CrToCrlf => {
                let mut out = Vec::with_capacity(data.len() + 8);
                for b in data {
                    match b {
                        b'\r' => {
                            if !self.flag {
                                out.extend(b"\r\n");
                                self.flag = true;
                            }
                        }
                        b'\n' => {
                            if !self.flag {
                                out.extend(b"\r\n");
                            }
                            self.flag = false;
                        }
                        _ => {
                            out.push(b);
                            self.flag = false;
                        }
                    }
                }
                out
            }
        }
    }
}

/// Input side: typed utf-8 text -> device bytes.
pub struct TxCodec {
    enc: &'static Encoding,
    line_ending: String,
}

impl TxCodec {
    pub fn new(o: &CodecOptions) -> Self {
        Self { enc: charset(&o.encode), line_ending: o.tx_line_ending.clone() }
    }

    pub fn set_charset(&mut self, label: &str) {
        self.enc = charset(label);
    }

    pub fn apply(&self, text: &str) -> Vec<u8> {
        let converted;
        let text = if self.line_ending.is_empty() || self.line_ending == "\r" {
            text
        } else {
            converted = text.replace("\r\n", "\r").replace('\n', "\r").replace('\r', &self.line_ending);
            &converted
        };
        if self.enc == UTF_8 { text.as_bytes().to_vec() } else { self.enc.encode(text).0.into_owned() }
    }
}

fn charset(label: &str) -> &'static Encoding {
    Encoding::for_label(label.trim().as_bytes()).unwrap_or(UTF_8)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn opts(encode: &str, tx: &str, rx: &str) -> CodecOptions {
        CodecOptions { encode: encode.into(), tx_line_ending: tx.into(), rx_line_ending: rx.into() }
    }

    #[test]
    fn line_endings_across_chunks() {
        let mut c = RxCodec::new(&opts("", "", "lf_to_crlf"));
        assert_eq!(c.apply(b"a\nb\r".to_vec()), b"a\r\nb\r");
        assert_eq!(c.apply(b"\nc".to_vec()), b"\nc"); // CR LF split across chunks
        let mut c = RxCodec::new(&opts("", "", "cr_to_crlf"));
        assert_eq!(c.apply(b"a\r\r".to_vec()), b"a\r\n");
        assert_eq!(c.apply(b"\nb\n".to_vec()), b"b\r\n");
        assert_eq!(TxCodec::new(&opts("", "\r\n", "")).apply("ls\r"), b"ls\r\n");
        assert_eq!(TxCodec::new(&opts("", "\n", "")).apply("a\r\nb\r"), b"a\nb\n");
    }

    #[test]
    fn gbk_both_ways() {
        let o = opts("gbk", "", "");
        let gbk = TxCodec::new(&o).apply("中文");
        assert_eq!(gbk, [0xd6, 0xd0, 0xce, 0xc4]);
        let mut rx = RxCodec::new(&o);
        // split inside a character
        let mut out = rx.apply(gbk[..3].to_vec());
        out.extend(rx.apply(gbk[3..].to_vec()));
        assert_eq!(String::from_utf8(out).unwrap(), "中文");
    }

    #[test]
    fn switch_charset() {
        let mut rx = RxCodec::new(&opts("", "", ""));
        assert!(rx.is_noop());
        rx.set_charset("gbk");
        assert_eq!(rx.apply(vec![0xd6, 0xd0]), "中".as_bytes());
        rx.set_charset("utf-8");
        assert!(rx.is_noop());
        let mut tx = TxCodec::new(&opts("", "", ""));
        tx.set_charset("gbk");
        assert_eq!(tx.apply("中"), [0xd6, 0xd0]);
    }
}
