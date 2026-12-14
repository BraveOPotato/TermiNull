//! Port forwards (`-L`, `-R`, `-D`, remote `-D`) and the agent / X11 channels
//! the server opens back to us.

use std::sync::{Arc, Weak};

use russh::client::{Handle, Msg};
use russh::Channel;
use serde::{Deserialize, Serialize};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;

use super::{Client, SshConn};
use crate::proxy::{self, Io};
use crate::{Error, Result};

#[derive(Deserialize, Serialize, Debug, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Tunnel {
    /// forwardLocalToRemote | forwardRemoteToLocal | dynamicForward | remoteDynamicForward
    pub ssh_tunnel: String,
    pub ssh_tunnel_local_host: String,
    pub ssh_tunnel_local_port: u16,
    pub ssh_tunnel_remote_host: String,
    pub ssh_tunnel_remote_port: u16,
    pub name: String,
}

impl Tunnel {
    fn local_host(&self) -> &str {
        if self.ssh_tunnel_local_host.is_empty() { "127.0.0.1" } else { &self.ssh_tunnel_local_host }
    }
    fn remote_host(&self) -> &str {
        if self.ssh_tunnel_remote_host.is_empty() { "127.0.0.1" } else { &self.ssh_tunnel_remote_host }
    }

    /// Like the `ssh` flag that would create it.
    pub fn describe(&self) -> String {
        let (l, lp, r, rp) = (self.local_host(), self.ssh_tunnel_local_port, self.remote_host(), self.ssh_tunnel_remote_port);
        match self.ssh_tunnel.as_str() {
            "forwardRemoteToLocal" => format!("-R {r}:{rp}:{l}:{lp}"),
            "dynamicForward" => format!("-D {l}:{lp}"),
            "remoteDynamicForward" => format!("-R {r}:{rp}"),
            _ => format!("-L {l}:{lp}:{r}:{rp}"),
        }
    }
}

/// A tunnel on a live connection, as the session toolbar lists it
/// (electerm's SshTunnelManager).
#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TunnelState {
    pub id: String,
    pub ssh_tunnel: Tunnel,
    /// stopped | starting | running | stopping | error
    pub status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

pub(super) struct Entry {
    state: TunnelState,
    stop: Option<Stop>,
}

/// How to take a running forward down.
enum Stop {
    Local(oneshot::Sender<()>),
    Remote(String, u32),
}

impl SshConn {
    pub fn tunnels(&self) -> Vec<TunnelState> {
        self.shared.tunnels.lock().unwrap().iter().map(|e| e.state.clone()).collect()
    }

    /// Register and start a forward. The entry stays (status `error`) when it fails.
    pub async fn add_tunnel(&self, t: Tunnel) -> Result<()> {
        let id = uuid::Uuid::new_v4().simple().to_string();
        let state = TunnelState { id: id.clone(), ssh_tunnel: t, status: "stopped", error: None };
        self.shared.tunnels.lock().unwrap().push(Entry { state, stop: None });
        self.start_tunnel(&id).await
    }

    /// Toolbar commands: start | stop | remove an entry.
    pub async fn tunnel_command(&self, command: &str, id: &str) -> Result<()> {
        match command {
            "start" => self.start_tunnel(id).await,
            "stop" => self.stop_tunnel(id).await,
            "remove" => {
                self.stop_tunnel(id).await?;
                self.shared.tunnels.lock().unwrap().retain(|e| e.state.id != id);
                Ok(())
            }
            _ => Err(Error::msg("Unknown tunnel command")),
        }
    }

    /// Run `f` on an idle entry.
    fn with_idle<R>(&self, id: &str, f: impl FnOnce(&mut Entry) -> R) -> Result<R> {
        let mut list = self.shared.tunnels.lock().unwrap();
        let e = list.iter_mut().find(|e| e.state.id == id).ok_or_else(|| Error::msg("Tunnel no longer exists"))?;
        if matches!(e.state.status, "starting" | "stopping") {
            return Err(Error::msg("Tunnel operation in progress"));
        }
        Ok(f(e))
    }

    fn set(&self, id: &str, f: impl FnOnce(&mut Entry)) {
        if let Some(e) = self.shared.tunnels.lock().unwrap().iter_mut().find(|e| e.state.id == id) {
            f(e)
        }
    }

    async fn start_tunnel(&self, id: &str) -> Result<()> {
        let t = self.with_idle(id, |e| {
            if e.stop.is_some() {
                return None;
            }
            e.state.status = "starting";
            e.state.error = None;
            Some(e.state.ssh_tunnel.clone())
        })?;
        let Some(t) = t else { return Ok(()) };
        match start(self, t).await {
            Ok(stop) => {
                self.set(id, |e| (e.stop, e.state.status) = (Some(stop), "running"));
                Ok(())
            }
            Err(err) => {
                let msg = err.to_string();
                self.set(id, |e| (e.state.status, e.state.error) = ("error", Some(msg)));
                Err(err)
            }
        }
    }

    /// A remote listener the server refuses to cancel stays `running`, with the error.
    async fn stop_tunnel(&self, id: &str) -> Result<()> {
        let stop = self.with_idle(id, |e| {
            let stop = e.stop.take();
            if stop.is_some() {
                e.state.status = "stopping";
                e.state.error = None;
            }
            stop
        })?;
        let res = match stop {
            None => return Ok(()),
            Some(Stop::Local(tx)) => {
                let _ = tx.send(());
                Ok(())
            }
            Some(Stop::Remote(host, port)) => match self.h.cancel_tcpip_forward(host.clone(), port).await {
                Ok(()) => {
                    self.shared.remote.lock().unwrap().retain(|t| !(t.ssh_tunnel_remote_port as u32 == port && t.remote_host() == host));
                    Ok(())
                }
                Err(err) => Err((Stop::Remote(host, port), err)),
            },
        };
        match res {
            Ok(()) => {
                self.set(id, |e| e.state.status = "stopped");
                Ok(())
            }
            Err((stop, err)) => {
                let msg = err.to_string();
                self.set(id, |e| (e.stop, e.state.status, e.state.error) = (Some(stop), "running", Some(msg)));
                Err(err.into())
            }
        }
    }
}

async fn start(conn: &SshConn, t: Tunnel) -> Result<Stop> {
    match t.ssh_tunnel.as_str() {
        "forwardRemoteToLocal" | "remoteDynamicForward" => {
            let host = t.remote_host().to_string();
            let port = conn.h.tcpip_forward(host.clone(), t.ssh_tunnel_remote_port as u32).await?;
            let mut t = t;
            if t.ssh_tunnel_remote_port == 0 {
                t.ssh_tunnel_remote_port = port as u16; // server picked one
            }
            let port = t.ssh_tunnel_remote_port as u32;
            conn.shared.remote.lock().unwrap().push(t);
            Ok(Stop::Remote(host, port))
        }
        "dynamicForward" => listen(conn, t, true).await,
        _ => listen(conn, t, false).await,
    }
}

/// `-L` (or `-D` with `socks`): accept locally, open a direct-tcpip channel.
async fn listen(conn: &SshConn, t: Tunnel, socks: bool) -> Result<Stop> {
    let listener = TcpListener::bind((t.local_host(), t.ssh_tunnel_local_port)).await?;
    // Stop listening once the connection is gone (its `alive` sender drops) or on request.
    let weak: Weak<Handle<Client>> = Arc::downgrade(&conn.h);
    let mut alive = conn.shared.alive.subscribe();
    let (stop, mut stopped) = oneshot::channel();
    tokio::spawn(async move {
        loop {
            let (mut sock, peer) = tokio::select! {
                r = listener.accept() => match r { Ok(r) => r, Err(_) => break },
                _ = alive.changed() => break,
                _ = &mut stopped => break,
            };
            let Some(h) = weak.upgrade() else { break };
            let t = t.clone();
            tokio::spawn(async move {
                let res: Result<()> = async {
                    let (host, port, req) = if socks {
                        let req = proxy::socks_accept(&mut sock).await?;
                        (req.host.clone(), req.port, Some(req))
                    } else {
                        (t.remote_host().to_string(), t.ssh_tunnel_remote_port, None)
                    };
                    let ch = h.channel_open_direct_tcpip(host, port as u32, peer.ip().to_string(), peer.port() as u32).await;
                    if let Some(req) = &req {
                        req.reply(&mut sock, ch.is_ok()).await?;
                    }
                    pipe(sock, ch?.into_stream()).await;
                    Ok(())
                }
                .await;
                if let Err(e) = res {
                    log::debug!("tunnel {}: {e}", t.describe());
                }
            });
        }
    });
    Ok(Stop::Local(stop))
}

/// Which `-R` listener a forwarded channel belongs to. Servers report either
/// the address we asked for or the one they bound, so fall back to the port.
pub(super) fn find_remote(list: &[Tunnel], addr: &str, port: u32) -> Option<Tunnel> {
    let same_port = |t: &&Tunnel| t.ssh_tunnel_remote_port as u32 == port;
    list.iter().filter(same_port).find(|t| t.remote_host() == addr).or_else(|| list.iter().find(same_port)).cloned()
}

/// A connection arrived on a `-R` listener.
pub(super) async fn serve_remote(t: Tunnel, ch: Channel<Msg>) {
    let mut stream = ch.into_stream();
    let res: Result<()> = async {
        if t.ssh_tunnel == "remoteDynamicForward" {
            let req = proxy::socks_accept(&mut stream).await?;
            let target = TcpStream::connect((req.host.as_str(), req.port)).await;
            req.reply(&mut stream, target.is_ok()).await?;
            pipe(stream, target?).await;
        } else {
            pipe(stream, TcpStream::connect((t.local_host(), t.ssh_tunnel_local_port)).await?).await;
        }
        Ok(())
    }
    .await;
    if let Err(e) = res {
        log::debug!("tunnel {}: {e}", t.describe());
    }
}

async fn pipe(mut a: impl Io, mut b: impl Io) {
    let _ = tokio::io::copy_bidirectional(&mut a, &mut b).await;
}

/// `ssh -A`: the server wants to talk to our agent.
pub(super) async fn serve_agent(path: String, ch: Channel<Msg>) {
    #[cfg(unix)]
    let agent = tokio::net::UnixStream::connect(&path).await;
    #[cfg(windows)]
    let agent = tokio::net::windows::named_pipe::ClientOptions::new().open(&path);
    match agent {
        Ok(a) => pipe(ch.into_stream(), a).await,
        Err(e) => log::warn!("agent forward: {path}: {e}"),
    }
}

/// `ssh -X`: a remote X client connected; hand it to the local X server.
pub(super) async fn serve_x11(display: String, ch: Channel<Msg>) {
    match x11_connect(&display).await {
        Ok(x) => pipe(ch.into_stream(), x).await,
        Err(e) => log::warn!("x11 forward to {display}: {e}"),
    }
}

async fn x11_connect(display: &str) -> Result<Box<dyn Io>> {
    #[cfg(unix)]
    if display.contains('/') {
        return Ok(Box::new(tokio::net::UnixStream::connect(display).await?));
    }
    let (host, rest) = display.rsplit_once(':').ok_or_else(|| Error::msg(format!("bad DISPLAY {display}")))?;
    let n: u16 = rest.split('.').next().unwrap_or("0").parse().unwrap_or(0);
    #[cfg(unix)]
    if host.is_empty() || host == "unix" {
        return Ok(Box::new(tokio::net::UnixStream::connect(format!("/tmp/.X11-unix/X{n}")).await?));
    }
    let host = if host.is_empty() { "127.0.0.1" } else { host };
    Ok(Box::new(TcpStream::connect((host, 6000 + n)).await?))
}

/// The local X server's auth cookie (`xauth list`), or a random one.
pub(super) async fn x11_cookie(display: &str) -> (String, String) {
    const PROTO: &str = "MIT-MAGIC-COOKIE-1";
    let out = tokio::process::Command::new("xauth").arg("list").arg(display).output().await;
    let cookie = out.ok().and_then(|o| {
        String::from_utf8_lossy(&o.stdout)
            .lines()
            .find_map(|l| l.split_once(PROTO).map(|(_, c)| c.trim().to_string()))
    });
    (PROTO.into(), cookie.unwrap_or_else(|| uuid::Uuid::new_v4().simple().to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remote_match() {
        let t = |h: &str, p| Tunnel { ssh_tunnel_remote_host: h.into(), ssh_tunnel_remote_port: p, name: h.into(), ..Default::default() };
        let list = vec![t("0.0.0.0", 80), t("127.0.0.1", 80), t("", 90)];
        assert_eq!(find_remote(&list, "127.0.0.1", 80).unwrap().name, "127.0.0.1");
        assert_eq!(find_remote(&list, "::1", 80).unwrap().name, "0.0.0.0");
        assert_eq!(find_remote(&list, "localhost", 90).unwrap().name, "");
        assert!(find_remote(&list, "x", 1).is_none());
    }
}
