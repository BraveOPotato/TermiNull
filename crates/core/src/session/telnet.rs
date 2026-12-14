//! Telnet client: TCP + minimal option negotiation (RFC 854/1073/1091)
//! and electerm's optional auto-login via login/password prompts.

use serde::Deserialize;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use regex::Regex;

use super::{Input, InputRx, Output, Sink};
use crate::Result;

#[derive(Deserialize, Debug, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct TelnetOptions {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub password: String,
    pub term: String,
    pub cols: u16,
    pub rows: u16,
    /// `socks5://...` / `http://...`
    pub proxy: String,
    /// Regex, plain or `/pattern/flags`. Empty = electerm's default.
    pub login_prompt: String,
    pub password_prompt: String,
}

const IAC: u8 = 255;
const DONT: u8 = 254;
const DO: u8 = 253;
const WONT: u8 = 252;
const WILL: u8 = 251;
const SB: u8 = 250;
const SE: u8 = 240;
const ECHO: u8 = 1;
const SGA: u8 = 3;
const TTYPE: u8 = 24;
const NAWS: u8 = 31;

/// Byte-at-a-time telnet decoder. Feed it raw socket bytes, get back terminal
/// data plus the negotiation replies to write to the socket.
#[derive(Default)]
pub struct Parser {
    state: State,
    sb: Vec<u8>,
    pub term: String,
    pub size: (u16, u16),
    naws: bool,
}

#[derive(Default, PartialEq)]
enum State {
    #[default]
    Data,
    Iac,
    Opt(u8),
    Sb,
    SbIac,
}

impl Parser {
    pub fn feed(&mut self, input: &[u8], data: &mut Vec<u8>, reply: &mut Vec<u8>) {
        for &b in input {
            self.state = match std::mem::take(&mut self.state) {
                State::Data if b == IAC => State::Iac,
                State::Data => {
                    data.push(b);
                    State::Data
                }
                State::Iac => match b {
                    IAC => {
                        data.push(IAC);
                        State::Data
                    }
                    DO | DONT | WILL | WONT => State::Opt(b),
                    SB => {
                        self.sb.clear();
                        State::Sb
                    }
                    _ => State::Data,
                },
                State::Opt(cmd) => {
                    self.negotiate(cmd, b, reply);
                    State::Data
                }
                State::Sb if b == IAC => State::SbIac,
                State::Sb => {
                    self.sb.push(b);
                    State::Sb
                }
                State::SbIac if b == SE => {
                    // TTYPE SEND -> TTYPE IS <term>
                    if self.sb.first() == Some(&TTYPE) && self.sb.get(1) == Some(&1) {
                        reply.extend([IAC, SB, TTYPE, 0]);
                        reply.extend(self.term.as_bytes());
                        reply.extend([IAC, SE]);
                    }
                    State::Data
                }
                State::SbIac => {
                    self.sb.push(b);
                    State::Sb
                }
            };
        }
    }

    fn negotiate(&mut self, cmd: u8, opt: u8, reply: &mut Vec<u8>) {
        match (cmd, opt) {
            (WILL, ECHO | SGA) => reply.extend([IAC, DO, opt]),
            (WILL, _) => reply.extend([IAC, DONT, opt]),
            (DO, TTYPE | SGA) => reply.extend([IAC, WILL, opt]),
            (DO, NAWS) => {
                self.naws = true;
                reply.extend([IAC, WILL, NAWS]);
                reply.extend(self.naws_bytes());
            }
            (DO, _) => reply.extend([IAC, WONT, opt]),
            _ => {} // DONT / WONT need no answer
        }
    }

    pub fn naws_bytes(&self) -> Vec<u8> {
        if !self.naws {
            return vec![];
        }
        let (c, r) = self.size;
        let mut v = vec![IAC, SB, NAWS];
        for b in [(c >> 8) as u8, c as u8, (r >> 8) as u8, r as u8] {
            v.push(b);
            if b == IAC {
                v.push(IAC);
            }
        }
        v.extend([IAC, SE]);
        v
    }
}

/// Escape IAC bytes in user input.
fn escape(d: &[u8]) -> Vec<u8> {
    let mut v = Vec::with_capacity(d.len());
    for &b in d {
        v.push(b);
        if b == IAC {
            v.push(IAC);
        }
    }
    v
}

/// Auto-login: answer the first login prompt and the first password prompt.
struct AutoLogin {
    user: Option<String>,
    pass: Option<String>,
    login_re: Regex,
    pass_re: Regex,
    tail: String,
}

/// `/pattern/flags` (JS style, as electerm stores it) or a plain pattern.
fn js_regex(s: &str, default: &str) -> Regex {
    let s = if s.trim().is_empty() { default } else { s.trim() };
    let re = match s.strip_prefix('/').and_then(|r| r.rsplit_once('/')) {
        Some((pat, flags)) => {
            let f: String = flags.chars().filter(|c| "imsu".contains(*c) && *c != 'u').collect();
            if f.is_empty() { pat.to_string() } else { format!("(?{f}){pat}") }
        }
        None => s.to_string(),
    };
    Regex::new(&re).unwrap_or_else(|_| Regex::new(&regex::escape(s)).unwrap())
}

impl AutoLogin {
    fn new(o: &TelnetOptions) -> Self {
        Self {
            user: Some(o.username.clone()).filter(|s| !s.is_empty()),
            pass: Some(o.password.clone()).filter(|s| !s.is_empty()),
            login_re: js_regex(&o.login_prompt, r"/login[: ]*$|user(name)?[: ]*$/i"),
            pass_re: js_regex(&o.password_prompt, r"/password[: ]*$/i"),
            tail: String::new(),
        }
    }

    fn check(&mut self, data: &[u8]) -> Option<String> {
        if self.user.is_none() && self.pass.is_none() {
            return None;
        }
        self.tail.push_str(&String::from_utf8_lossy(data));
        let start = self.tail.len().saturating_sub(256);
        let start = (start..=self.tail.len()).find(|i| self.tail.is_char_boundary(*i)).unwrap_or(0);
        self.tail.drain(..start);
        let answer = if self.user.is_some() && self.login_re.is_match(&self.tail) {
            self.user.take()
        } else if self.pass.is_some() && self.pass_re.is_match(&self.tail) {
            self.pass.take()
        } else {
            None
        };
        if answer.is_some() {
            self.tail.clear();
        }
        answer.map(|a| a + "\r")
    }
}

pub async fn start(o: TelnetOptions, mut rx: InputRx, sink: Sink) -> Result<()> {
    let port = if o.port == 0 { 23 } else { o.port };
    let stream = crate::proxy::dial(&o.proxy, &o.host, port).await?;
    let (mut rd, mut wr) = stream.into_split();
    let mut parser = Parser {
        term: if o.term.is_empty() { "xterm-256color".into() } else { o.term.clone() },
        size: (o.cols, o.rows),
        ..Default::default()
    };
    let mut login = AutoLogin::new(&o);

    tokio::spawn(async move {
        let mut buf = vec![0u8; 32 * 1024];
        let reason = loop {
            tokio::select! {
                r = rd.read(&mut buf) => match r {
                    Ok(0) => break None,
                    Err(e) => break Some(e.to_string()),
                    Ok(n) => {
                        let (mut data, mut reply) = (vec![], vec![]);
                        parser.feed(&buf[..n], &mut data, &mut reply);
                        if let Some(ans) = login.check(&data) {
                            reply.extend(escape(ans.as_bytes()));
                        }
                        if !reply.is_empty() && wr.write_all(&reply).await.is_err() {
                            break None;
                        }
                        if !data.is_empty() {
                            sink(Output::Data(data));
                        }
                    }
                },
                msg = rx.recv() => match msg {
                    Some(Input::Data(d)) => { let _ = wr.write_all(&escape(&d)).await; }
                    Some(Input::Resize { cols, rows }) => {
                        parser.size = (cols, rows);
                        let _ = wr.write_all(&parser.naws_bytes()).await;
                    }
                    Some(Input::Close) | None => break None,
                }
            }
        };
        sink(Output::Closed(reason));
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn negotiation_and_data() {
        let mut p = Parser { term: "xterm".into(), size: (80, 24), ..Default::default() };
        let (mut data, mut reply) = (vec![], vec![]);
        // "hi", DO NAWS, WILL ECHO, escaped 0xff, DO LINEMODE(34), SB TTYPE SEND SE
        let input = [b'h', b'i', IAC, DO, NAWS, IAC, WILL, ECHO, IAC, IAC, IAC, DO, 34, IAC, SB, TTYPE, 1, IAC, SE];
        // split mid-sequence to check state carries over
        p.feed(&input[..3], &mut data, &mut reply);
        p.feed(&input[3..], &mut data, &mut reply);
        assert_eq!(data, vec![b'h', b'i', IAC]);
        let mut want = vec![IAC, WILL, NAWS, IAC, SB, NAWS, 0, 80, 0, 24, IAC, SE, IAC, DO, ECHO, IAC, WONT, 34];
        want.extend([IAC, SB, TTYPE, 0, b'x', b't', b'e', b'r', b'm', IAC, SE]);
        assert_eq!(reply, want);
    }

    #[test]
    fn auto_login() {
        let o = TelnetOptions { username: "bob".into(), password: "pw".into(), ..Default::default() };
        let mut l = AutoLogin::new(&o);
        assert_eq!(l.check(b"Welcome\r\nlog"), None);
        assert_eq!(l.check(b"in: ").as_deref(), Some("bob\r"));
        assert_eq!(l.check(b"Password:").as_deref(), Some("pw\r"));
        assert_eq!(l.check(b"login: "), None);
        let o = TelnetOptions { username: "u".into(), login_prompt: "/name>$/i".into(), ..o };
        let mut l = AutoLogin::new(&o);
        assert_eq!(l.check(b"login: "), None);
        assert_eq!(l.check(b"\r\nName>").as_deref(), Some("u\r"));
    }
}
