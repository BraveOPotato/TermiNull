//! SSH: connect (direct, proxy, ProxyCommand, jump hosts), authenticate,
//! interactive shell, sftp channel, port forwards, agent / X11 forwarding.

mod auth;
mod tunnel;

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use russh::client::{self, Handle};
use russh::keys::PublicKeyOrCertificate;
use russh::{Channel, ChannelMsg, Disconnect};
use russh_sftp::client::SftpSession;
use serde::Deserialize;

use crate::proxy::{self, BoxIo};
use crate::session::{Input, InputRx, Output, Prompt, Prompter, Sink};
use crate::{Error, Result};

pub use tunnel::{Tunnel, TunnelState};

#[derive(Deserialize, Debug, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct HopOptions {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub password: String,
    /// Private key file *content* (as electerm stores it).
    pub private_key: String,
    /// Used when `private_key` is empty.
    pub private_key_path: String,
    pub passphrase: String,
    /// OpenSSH certificate content (or path) for the private key.
    pub certificate: String,
    pub certificate_path: String,
}

#[derive(Deserialize, Debug, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct SshOptions {
    #[serde(flatten)]
    pub target: HopOptions,
    pub use_ssh_agent: bool,
    /// Agent socket path; empty = `$SSH_AUTH_SOCK`.
    pub ssh_agent: String,
    /// Only offer this agent key (OpenSSH public key or `SHA256:` fingerprint).
    pub agent_identity: String,
    /// `ssh -A`
    pub agent_forward: bool,
    /// `ssh -X`
    pub x11: bool,
    pub term: String,
    pub cols: u16,
    pub rows: u16,
    pub env_lang: String,
    /// `KEY1=VALUE1 KEY2=VALUE2`
    pub set_env: String,
    pub start_directory: String,
    /// ms, 0 = off
    pub keepalive_interval: u64,
    /// ms
    pub ready_timeout: u64,
    /// `socks5://host:port`, `http://...`
    pub proxy: String,
    /// OpenSSH ProxyCommand (`%h %p %r`). Wins over `proxy`.
    pub proxy_command: String,
    /// Answers for keyboard-interactive prompts, one per line.
    pub interactive_values: String,
    /// Skip the keyboard-interactive method entirely.
    pub ignore_keyboard_interactive: bool,
    /// Comma/newline separated words marking a prompt as 2FA (never sent the saved password).
    #[serde(rename = "keyword2FA")]
    pub keyword_2fa: String,
    /// Algorithm preferences, in order. Empty = russh defaults.
    pub kex: Vec<String>,
    pub cipher: Vec<String>,
    pub hmac: Vec<String>,
    pub server_host_key: Vec<String>,
    pub compress: Vec<String>,
    pub connection_hoppings: Vec<HopOptions>,
    pub ssh_tunnels: Vec<Tunnel>,
    /// Open the shell on this session's connection instead of connecting
    /// (electerm "new tab on same connection").
    pub share_from: String,
}

/// Connection-wide state the handler needs for server-initiated channels.
struct Shared {
    /// `-R` listeners registered on the server.
    remote: Mutex<Vec<Tunnel>>,
    /// Every forward of this connection, for the toolbar's tunnel control.
    tunnels: Mutex<Vec<tunnel::Entry>>,
    /// Agent socket for `-A`; `None` = refuse agent channels.
    agent: Option<String>,
    /// Local X display for `-X`.
    x11: Option<String>,
    /// Dropped with the connection; local listeners watch it to shut down.
    alive: tokio::sync::watch::Sender<()>,
    /// Open shells; the last one to end disconnects.
    shells: std::sync::atomic::AtomicUsize,
}

pub struct Client {
    host: String,
    port: u16,
    /// Asks the user to trust unknown / changed host keys. `None` = trust on
    /// first use, refuse changed keys (used by non-interactive callers).
    ask: Option<Prompter>,
    /// Set when the server key was rejected, to explain the failure.
    rejected: Arc<Mutex<Option<String>>>,
    shared: Arc<Shared>,
}

impl Client {
    fn target(&self) -> String {
        if self.port == 22 { self.host.clone() } else { format!("[{}]:{}", self.host, self.port) }
    }

    async fn confirm(&self, name: String, instructions: Vec<String>, submit: &'static str) -> bool {
        let Some(ask) = &self.ask else { return false };
        let p = Prompt { name, instructions, mode: Some("confirm"), submit_text: Some(submit), ..Default::default() };
        !ask(p).await.is_empty()
    }

    fn reject(&self, msg: String) -> std::result::Result<bool, russh::Error> {
        *self.rejected.lock().unwrap() = Some(msg);
        Ok(false)
    }
}

impl client::Handler for Client {
    type Error = russh::Error;

    async fn check_server_key(&mut self, key: &PublicKeyOrCertificate) -> std::result::Result<bool, Self::Error> {
        let PublicKeyOrCertificate::PublicKey { key, .. } = key else {
            return Ok(true); // certificate validation is the CA's job
        };
        let path = known_hosts_path();
        let target = self.target();
        let fp = key.fingerprint(russh::keys::HashAlg::Sha256);
        let algo = key.algorithm().to_string();
        let file = path.display().to_string();
        match russh::keys::check_known_hosts_path(&self.host, self.port, key, &path) {
            Ok(true) => return Ok(true),
            Ok(false) => {
                let trusted = self.ask.is_none()
                    || self
                        .confirm(
                            format!("Trust SSH host key for {target}?"),
                            vec![
                                format!("The authenticity of host '{target}' can't be established."),
                                format!("Key type: {algo}"),
                                format!("Fingerprint: {fp}"),
                                format!("Known hosts file: {file}"),
                                "Trust this host key and add it to known_hosts?".into(),
                            ],
                            "Trust and Save",
                        )
                        .await;
                if !trusted {
                    return self.reject(format!("host key for {target} rejected"));
                }
            }
            Err(russh::keys::Error::KeyChanged { line }) => {
                let update = self
                    .confirm(
                        format!("SSH host key changed for {target}"),
                        vec![
                            "WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!".into(),
                            format!("The host key for '{target}' has changed."),
                            format!("New key type: {algo}"),
                            format!("New fingerprint: {fp}"),
                            format!("Known hosts file: {file}"),
                            "This could indicate a man-in-the-middle attack, or the remote host was reinstalled.".into(),
                            "Update the known_hosts entry with the new key?".into(),
                        ],
                        "Update Key",
                    )
                    .await;
                if !update {
                    return self.reject(format!(
                        "SSH host key verification failed for {target}. Presented {algo} fingerprint {fp} does not match {file}. \
                         Remove the old known_hosts entry if you trust the new host key."
                    ));
                }
                if let Err(e) = remove_line(&path, line) {
                    log::warn!("could not update known_hosts: {e}");
                }
            }
            Err(e) => return self.reject(format!("could not read {file}: {e}")),
        }
        if let Err(e) = russh::keys::known_hosts::learn_known_hosts_path(&self.host, self.port, key, &path) {
            log::warn!("could not save host key: {e}");
        }
        Ok(true)
    }

    async fn server_channel_open_forwarded_tcpip(
        &mut self,
        channel: Channel<client::Msg>,
        connected_address: &str,
        connected_port: u32,
        _originator_address: &str,
        _originator_port: u32,
        reply: client::ChannelOpenHandle,
        _session: &mut client::Session,
    ) -> std::result::Result<(), Self::Error> {
        let t = tunnel::find_remote(&self.shared.remote.lock().unwrap(), connected_address, connected_port);
        match t {
            Some(t) => {
                reply.accept().await;
                tokio::spawn(tunnel::serve_remote(t, channel));
            }
            None => reply.reject(russh::ChannelOpenFailure::AdministrativelyProhibited).await,
        }
        Ok(())
    }

    async fn server_channel_open_agent_forward(
        &mut self,
        channel: Channel<client::Msg>,
        reply: client::ChannelOpenHandle,
        _session: &mut client::Session,
    ) -> std::result::Result<(), Self::Error> {
        match self.shared.agent.clone() {
            Some(path) => {
                reply.accept().await;
                tokio::spawn(tunnel::serve_agent(path, channel));
            }
            None => reply.reject(russh::ChannelOpenFailure::AdministrativelyProhibited).await,
        }
        Ok(())
    }

    async fn server_channel_open_x11(
        &mut self,
        channel: Channel<client::Msg>,
        _originator_address: &str,
        _originator_port: u32,
        reply: client::ChannelOpenHandle,
        _session: &mut client::Session,
    ) -> std::result::Result<(), Self::Error> {
        match self.shared.x11.clone() {
            Some(display) => {
                reply.accept().await;
                tokio::spawn(tunnel::serve_x11(display, channel));
            }
            None => reply.reject(russh::ChannelOpenFailure::AdministrativelyProhibited).await,
        }
        Ok(())
    }
}

fn known_hosts_path() -> PathBuf {
    dirs::home_dir().unwrap_or_default().join(".ssh").join("known_hosts")
}

/// Drop 1-based line `n` from a file.
fn remove_line(path: &std::path::Path, n: usize) -> std::io::Result<()> {
    let text = std::fs::read_to_string(path)?;
    let kept: Vec<&str> = text.lines().enumerate().filter(|(i, _)| i + 1 != n).map(|(_, l)| l).collect();
    std::fs::write(path, kept.join("\n") + "\n")
}

/// A live, authenticated SSH connection. Cheap to clone.
#[derive(Clone)]
pub struct SshConn {
    h: Arc<Handle<Client>>,
    shared: Arc<Shared>,
}

impl SshConn {
    pub async fn sftp(&self) -> Result<SftpSession> {
        let ch = self.h.channel_open_session().await?;
        ch.request_subsystem(true, "sftp").await?;
        Ok(SftpSession::new(ch.into_stream()).await?)
    }

    /// Run a command on its own channel; past `timeout` it is abandoned (`timed_out`).
    pub async fn exec(&self, cmd: &str, timeout: std::time::Duration) -> Result<ExecOutput> {
        let mut ch = self.h.channel_open_session().await?;
        ch.exec(true, cmd).await?;
        let (mut stdout, mut stderr, mut exit_code) = (vec![], vec![], None);
        let read = async {
            while let Some(msg) = ch.wait().await {
                match msg {
                    ChannelMsg::Data { data } => stdout.extend_from_slice(&data),
                    ChannelMsg::ExtendedData { data, .. } => stderr.extend_from_slice(&data),
                    ChannelMsg::ExitStatus { exit_status } => exit_code = Some(exit_status),
                    _ => {}
                }
            }
        };
        let timed_out = tokio::time::timeout(timeout, read).await.is_err();
        let text = |b: Vec<u8>| String::from_utf8_lossy(&b).into_owned();
        Ok(ExecOutput { stdout: text(stdout), stderr: text(stderr), exit_code, timed_out })
    }
}

/// [`SshConn::exec`]'s result (electerm's runCmd / execCmd shape).
#[derive(serde::Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ExecOutput {
    pub stdout: String,
    pub stderr: String,
    pub exit_code: Option<u32>,
    pub timed_out: bool,
}

/// What the algorithm pickers can offer, in russh's default order.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Algorithms {
    kex: Vec<String>,
    cipher: Vec<String>,
    hmac: Vec<String>,
    server_host_key: Vec<String>,
    compress: Vec<String>,
}

pub fn algorithms() -> Algorithms {
    fn names<T: AsRef<str>>(v: &[T]) -> Vec<String> {
        v.iter().map(|n| n.as_ref().to_string()).collect()
    }
    let p = russh::Preferred::default();
    Algorithms {
        kex: names(&p.kex),
        cipher: names(&p.cipher),
        hmac: names(&p.mac),
        server_host_key: p.key.iter().map(|a| a.to_string()).collect(),
        compress: names(&p.compression),
    }
}

fn config(o: &SshOptions) -> Arc<client::Config> {
    let mut preferred = russh::Preferred::default();
    fn pick<T: for<'a> TryFrom<&'a str> + Clone>(names: &[String]) -> Option<Vec<T>> {
        let v: Vec<T> = names.iter().filter_map(|n| T::try_from(n.as_str()).ok()).collect();
        (!v.is_empty()).then_some(v)
    }
    if let Some(v) = pick(&o.kex) {
        preferred.kex = v.into();
    }
    if let Some(v) = pick(&o.cipher) {
        preferred.cipher = v.into();
    }
    if let Some(v) = pick(&o.hmac) {
        preferred.mac = v.into();
    }
    if let Some(v) = pick(&o.compress) {
        preferred.compression = v.into();
    }
    let keys: Vec<_> = o.server_host_key.iter().filter_map(|n| n.parse::<russh::keys::Algorithm>().ok()).collect();
    if !keys.is_empty() {
        preferred.key = keys.into();
    }
    Arc::new(client::Config {
        keepalive_interval: (o.keepalive_interval > 0).then(|| Duration::from_millis(o.keepalive_interval)),
        keepalive_max: 10,
        nodelay: true,
        preferred,
        ..Default::default()
    })
}

fn whoami() -> String {
    std::env::var("USER").or_else(|_| std::env::var("USERNAME")).unwrap_or_else(|_| "root".into())
}

fn port_of(hop: &HopOptions) -> u16 {
    if hop.port == 0 { 22 } else { hop.port }
}

/// Connect through the proxy / jump hosts (if any) to the target and
/// authenticate.
pub async fn connect(o: &SshOptions, ask: Option<Prompter>) -> Result<SshConn> {
    let timeout = Duration::from_millis(if o.ready_timeout == 0 { 50_000 } else { o.ready_timeout });
    let shared = Arc::new(Shared {
        remote: Default::default(),
        tunnels: Default::default(),
        agent: o.agent_forward.then(|| auth::agent_path(o)).flatten(),
        x11: o.x11.then(|| std::env::var("DISPLAY").unwrap_or_else(|_| ":0".into())),
        alive: tokio::sync::watch::channel(()).0,
        shells: Default::default(),
    });
    let ask_ref = ask.as_ref();
    let h = tokio::time::timeout(timeout, async {
        let cfg = config(o);
        let mut chain = o.connection_hoppings.iter().chain(std::iter::once(&o.target));
        let first = chain.next().unwrap();
        let user = if first.username.is_empty() { whoami() } else { first.username.clone() };
        let stream: BoxIo = if !o.proxy_command.trim().is_empty() {
            proxy::command(&o.proxy_command, &first.host, port_of(first), &user)?
        } else {
            Box::new(proxy::dial(&o.proxy, &first.host, port_of(first)).await?)
        };
        let mut h = handshake(cfg.clone(), first, stream, ask.clone(), shared.clone()).await?;
        auth::authenticate(&mut h, first, o, ask_ref).await?;
        for hop in chain {
            let ch = h.channel_open_direct_tcpip(hop.host.clone(), port_of(hop) as u32, "127.0.0.1", 0).await?;
            h = handshake(cfg.clone(), hop, Box::new(ch.into_stream()), ask.clone(), shared.clone()).await?;
            auth::authenticate(&mut h, hop, o, ask_ref).await?;
        }
        Ok::<_, Error>(h)
    })
    .await
    .map_err(|_| Error::msg("ssh connection timed out"))??;
    Ok(SshConn { h: Arc::new(h), shared })
}

async fn handshake(cfg: Arc<client::Config>, hop: &HopOptions, stream: BoxIo, ask: Option<Prompter>, shared: Arc<Shared>) -> Result<Handle<Client>> {
    let rejected = Arc::new(Mutex::new(None));
    let handler = Client { host: hop.host.clone(), port: port_of(hop), ask, rejected: rejected.clone(), shared };
    client::connect_stream(cfg, stream, handler).await.map_err(|e| match rejected.lock().unwrap().take() {
        Some(msg) => Error::msg(msg),
        None => e.into(),
    })
}

/// A shell on a new connection, or on `reuse` (a second tab on one connection).
pub async fn start_shell(o: SshOptions, mut rx: InputRx, sink: Sink, ask: Prompter, reuse: Option<SshConn>) -> Result<SshConn> {
    let shared = reuse.is_some();
    let conn = match reuse {
        Some(c) => c,
        None => connect(&o, Some(ask)).await?,
    };
    let mut ch = conn.h.channel_open_session().await?;
    if !o.env_lang.is_empty() {
        let _ = ch.set_env(false, "LANG", o.env_lang.as_str()).await;
    }
    for (k, v) in parse_env(&o.set_env) {
        let _ = ch.set_env(false, k, v).await;
    }
    if conn.shared.agent.is_some() {
        let _ = ch.agent_forward(false).await;
    }
    if let Some(display) = &conn.shared.x11 {
        let (proto, cookie) = tunnel::x11_cookie(display).await;
        let _ = ch.request_x11(false, false, proto, cookie, 0).await;
    }
    let term = if o.term.is_empty() { "xterm-256color" } else { &o.term };
    ch.request_pty(false, term, o.cols.max(1) as u32, o.rows.max(1) as u32, 0, 0, &[]).await?;
    ch.request_shell(true).await?;
    if !o.start_directory.is_empty() {
        let cd = format!("cd {}\r", shell_quote(&o.start_directory));
        ch.data_bytes(cd.into_bytes()).await?;
    }
    // the connection's tunnels came with its first tab
    for t in o.ssh_tunnels.iter().filter(|_| !shared) {
        if let Err(e) = conn.add_tunnel(t.clone()).await {
            sink(Output::Data(format!("\r\n[{}: {e}]\r\n", t.describe()).into_bytes()));
        }
    }

    let handle = conn.clone();
    handle.shared.shells.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    tokio::spawn(async move {
        let reason = loop {
            tokio::select! {
                msg = ch.wait() => match msg {
                    Some(ChannelMsg::Data { data }) => sink(Output::Data(data.to_vec())),
                    Some(ChannelMsg::ExtendedData { data, .. }) => sink(Output::Data(data.to_vec())),
                    Some(ChannelMsg::Eof | ChannelMsg::Close) | None => break None,
                    Some(_) => {}
                },
                msg = rx.recv() => match msg {
                    Some(Input::Data(d)) => {
                        if let Err(e) = ch.data_bytes(d).await { break Some(e.to_string()); }
                    }
                    Some(Input::Resize { cols, rows }) => {
                        let _ = ch.window_change(cols as u32, rows as u32, 0, 0).await;
                    }
                    Some(Input::Close) | None => break None,
                }
            }
        };
        let _ = ch.close().await;
        if handle.shared.shells.fetch_sub(1, std::sync::atomic::Ordering::SeqCst) == 1 {
            let _ = handle.h.disconnect(Disconnect::ByApplication, "", "en").await;
        }
        sink(Output::Closed(reason));
    });
    Ok(conn)
}

fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

/// `A=1 B="x y"` -> pairs.
fn parse_env(s: &str) -> Vec<(String, String)> {
    let mut out = vec![];
    let mut cur = String::new();
    let mut quote = None;
    for c in s.chars().chain(std::iter::once(' ')) {
        match (quote, c) {
            (None, '"' | '\'') => quote = Some(c),
            (Some(q), c) if c == q => quote = None,
            (None, c) if c.is_whitespace() => {
                if let Some((k, v)) = cur.split_once('=') {
                    out.push((k.to_string(), v.to_string()));
                }
                cur.clear();
            }
            (_, c) => cur.push(c),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    #[test]
    fn quote() {
        assert_eq!(super::shell_quote("/a b/it's"), r"'/a b/it'\''s'");
    }

    #[test]
    fn env() {
        let v = super::parse_env(r#"A=1  B="x y" C='z'"#);
        assert_eq!(v, vec![("A".into(), "1".into()), ("B".into(), "x y".into()), ("C".into(), "z".into())]);
    }
}
