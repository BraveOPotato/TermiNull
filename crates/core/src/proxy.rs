//! Outgoing connections through a proxy (`socks4://`, `socks4a://`,
//! `socks5://`, `socks5h://`, `http://`), or through an ssh `ProxyCommand`.
//! Shared by every protocol that dials TCP (ssh, telnet, vnc, ...).

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpStream;

use crate::{Error, Result};

/// Any byte stream a protocol can run over.
pub trait Io: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Io for T {}
pub type BoxIo = Box<dyn Io>;

/// Plain TCP, or through `proxy` when it is non-empty.
pub async fn dial(proxy: &str, host: &str, port: u16) -> Result<TcpStream> {
    let proxy = proxy.trim();
    if proxy.is_empty() {
        return Ok(TcpStream::connect((host, port)).await?);
    }
    let p = ProxyUrl::parse(proxy)?;
    let mut s = TcpStream::connect((p.host.as_str(), p.port)).await?;
    match p.scheme.as_str() {
        "socks5" | "socks5h" | "socks" => socks5(&mut s, &p, host, port).await?,
        "socks4" | "socks4a" => socks4(&mut s, &p, host, port).await?,
        "http" | "https" => http_connect(&mut s, &p, host, port).await?,
        other => return Err(Error::msg(format!("unsupported proxy scheme {other}"))),
    }
    Ok(s)
}

/// Run `cmd` (OpenSSH `ProxyCommand`, `%h %p %r` substituted) and talk over
/// its stdin/stdout.
pub fn command(cmd: &str, host: &str, port: u16, user: &str) -> Result<BoxIo> {
    let cmd = cmd.replace("%h", host).replace("%p", &port.to_string()).replace("%r", user).replace("%%", "%");
    let mut c = if cfg!(windows) {
        let mut c = tokio::process::Command::new("cmd");
        c.arg("/C").arg(&cmd);
        c
    } else {
        let mut c = tokio::process::Command::new("sh");
        c.arg("-c").arg(&cmd);
        c
    };
    let mut child = c
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::inherit())
        .kill_on_drop(true)
        .spawn()?;
    let (out, inp) = (child.stdout.take().unwrap(), child.stdin.take().unwrap());
    // The child dies with the stream (kill_on_drop), so keep it alongside.
    Ok(Box::new(WithChild { io: tokio::io::join(out, inp), _child: child }))
}

struct WithChild<T> {
    io: T,
    _child: tokio::process::Child,
}

impl<T: AsyncRead + Unpin> AsyncRead for WithChild<T> {
    fn poll_read(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &mut tokio::io::ReadBuf<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::pin::Pin::new(&mut self.io).poll_read(cx, buf)
    }
}

impl<T: AsyncWrite + Unpin> AsyncWrite for WithChild<T> {
    fn poll_write(mut self: std::pin::Pin<&mut Self>, cx: &mut std::task::Context<'_>, b: &[u8]) -> std::task::Poll<std::io::Result<usize>> {
        std::pin::Pin::new(&mut self.io).poll_write(cx, b)
    }
    fn poll_flush(mut self: std::pin::Pin<&mut Self>, cx: &mut std::task::Context<'_>) -> std::task::Poll<std::io::Result<()>> {
        std::pin::Pin::new(&mut self.io).poll_flush(cx)
    }
    fn poll_shutdown(mut self: std::pin::Pin<&mut Self>, cx: &mut std::task::Context<'_>) -> std::task::Poll<std::io::Result<()>> {
        std::pin::Pin::new(&mut self.io).poll_shutdown(cx)
    }
}

#[derive(Debug, PartialEq)]
struct ProxyUrl {
    scheme: String,
    host: String,
    port: u16,
    user: String,
    pass: String,
}

impl ProxyUrl {
    fn parse(s: &str) -> Result<Self> {
        let (scheme, rest) = s.split_once("://").unwrap_or(("socks5", s));
        let rest = rest.trim_end_matches('/');
        let (auth, hostport) = rest.rsplit_once('@').unwrap_or(("", rest));
        let (user, pass) = auth.split_once(':').unwrap_or((auth, ""));
        let (host, port) = hostport.rsplit_once(':').ok_or_else(|| Error::msg(format!("proxy {s} has no port")))?;
        Ok(Self {
            scheme: scheme.to_lowercase(),
            host: host.trim_matches(['[', ']']).to_string(),
            port: port.parse().map_err(|_| Error::msg(format!("bad proxy port in {s}")))?,
            user: user.to_string(),
            pass: pass.to_string(),
        })
    }
}

async fn socks5<S: Io>(s: &mut S, p: &ProxyUrl, host: &str, port: u16) -> Result<()> {
    let auth = !p.user.is_empty();
    s.write_all(if auth { &[5, 2, 0, 2] } else { &[5, 1, 0] }).await?;
    let mut r = [0u8; 2];
    s.read_exact(&mut r).await?;
    match r[1] {
        0 => {}
        2 if auth => {
            let mut m = vec![1, p.user.len() as u8];
            m.extend(p.user.as_bytes());
            m.push(p.pass.len() as u8);
            m.extend(p.pass.as_bytes());
            s.write_all(&m).await?;
            s.read_exact(&mut r).await?;
            if r[1] != 0 {
                return Err(Error::msg("socks5 proxy authentication failed"));
            }
        }
        _ => return Err(Error::msg("socks5 proxy: no acceptable auth method")),
    }
    let mut req = vec![5, 1, 0];
    match host.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V4(ip)) => {
            req.push(1);
            req.extend(ip.octets());
        }
        Ok(std::net::IpAddr::V6(ip)) => {
            req.push(4);
            req.extend(ip.octets());
        }
        Err(_) => {
            req.extend([3, host.len() as u8]);
            req.extend(host.as_bytes());
        }
    }
    req.extend(port.to_be_bytes());
    s.write_all(&req).await?;
    let mut head = [0u8; 4];
    s.read_exact(&mut head).await?;
    if head[1] != 0 {
        return Err(Error::msg(format!("socks5 proxy refused connection (code {})", head[1])));
    }
    let skip = match head[3] {
        1 => 4,
        4 => 16,
        3 => s.read_u8().await? as usize,
        _ => return Err(Error::msg("socks5 proxy: bad reply")),
    };
    let mut rest = vec![0u8; skip + 2];
    s.read_exact(&mut rest).await?;
    Ok(())
}

async fn socks4<S: Io>(s: &mut S, p: &ProxyUrl, host: &str, port: u16) -> Result<()> {
    let mut req = vec![4, 1];
    req.extend(port.to_be_bytes());
    let ip = host.parse::<std::net::Ipv4Addr>().ok();
    // socks4a: 0.0.0.x + hostname
    req.extend(ip.map(|i| i.octets()).unwrap_or([0, 0, 0, 1]));
    req.extend(p.user.as_bytes());
    req.push(0);
    if ip.is_none() {
        req.extend(host.as_bytes());
        req.push(0);
    }
    s.write_all(&req).await?;
    let mut r = [0u8; 8];
    s.read_exact(&mut r).await?;
    if r[1] != 0x5a {
        return Err(Error::msg(format!("socks4 proxy refused connection (code {})", r[1])));
    }
    Ok(())
}

async fn http_connect<S: Io>(s: &mut S, p: &ProxyUrl, host: &str, port: u16) -> Result<()> {
    let target = if host.contains(':') { format!("[{host}]:{port}") } else { format!("{host}:{port}") };
    let mut req = format!("CONNECT {target} HTTP/1.1\r\nHost: {target}\r\n");
    if !p.user.is_empty() {
        req += &format!("Proxy-Authorization: Basic {}\r\n", base64(format!("{}:{}", p.user, p.pass).as_bytes()));
    }
    req += "\r\n";
    s.write_all(req.as_bytes()).await?;
    // Read the response head byte by byte so no tunnel data is consumed.
    let mut head = vec![];
    while !head.ends_with(b"\r\n\r\n") {
        head.push(s.read_u8().await?);
        if head.len() > 8192 {
            return Err(Error::msg("http proxy: response too long"));
        }
    }
    let status = String::from_utf8_lossy(&head);
    let line = status.lines().next().unwrap_or_default();
    if line.split_whitespace().nth(1) != Some("200") {
        return Err(Error::msg(format!("http proxy: {line}")));
    }
    Ok(())
}

pub fn base64(input: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for c in input.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        for i in 0..4 {
            if i <= c.len() {
                out.push(T[(n >> (18 - 6 * i) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

/// A client's CONNECT request, read by [`socks_accept`].
pub struct SocksReq {
    pub host: String,
    pub port: u16,
    v4: bool,
}

impl SocksReq {
    /// Tell the client whether the target was reached.
    pub async fn reply<S: Io>(&self, s: &mut S, ok: bool) -> Result<()> {
        if self.v4 {
            s.write_all(&[0, if ok { 0x5a } else { 0x5b }, 0, 0, 0, 0, 0, 0]).await?;
        } else {
            s.write_all(&[5, if ok { 0 } else { 5 }, 0, 1, 0, 0, 0, 0, 0, 0]).await?;
        }
        Ok(())
    }
}

/// Server side of SOCKS4/4a/5 (no auth, CONNECT only) for `ssh -D`. Call
/// [`SocksReq::reply`] once the target is dialled.
pub async fn socks_accept<S: Io>(s: &mut S) -> Result<SocksReq> {
    let mut h = [0u8; 2];
    s.read_exact(&mut h).await?;
    if h[0] == 4 {
        // socks4 / socks4a
        let mut r = [0u8; 6];
        s.read_exact(&mut r).await?;
        let port = u16::from_be_bytes([r[0], r[1]]);
        let read_cstr = async |s: &mut S| -> Result<String> {
            let mut v = vec![];
            loop {
                let b = s.read_u8().await?;
                if b == 0 || v.len() > 255 {
                    break;
                }
                v.push(b);
            }
            Ok(String::from_utf8_lossy(&v).into_owned())
        };
        read_cstr(s).await?; // user id
        let host = if r[2] == 0 && r[3] == 0 && r[4] == 0 && r[5] != 0 {
            read_cstr(s).await?
        } else {
            std::net::Ipv4Addr::new(r[2], r[3], r[4], r[5]).to_string()
        };
        return Ok(SocksReq { host, port, v4: true });
    }
    let mut methods = vec![0u8; h[1] as usize];
    s.read_exact(&mut methods).await?;
    s.write_all(&[5, 0]).await?;
    let mut req = [0u8; 4];
    s.read_exact(&mut req).await?;
    if req[1] != 1 {
        s.write_all(&[5, 7, 0, 1, 0, 0, 0, 0, 0, 0]).await?;
        return Err(Error::msg("socks: only CONNECT is supported"));
    }
    let host = match req[3] {
        1 => {
            let mut a = [0u8; 4];
            s.read_exact(&mut a).await?;
            std::net::Ipv4Addr::from(a).to_string()
        }
        4 => {
            let mut a = [0u8; 16];
            s.read_exact(&mut a).await?;
            std::net::Ipv6Addr::from(a).to_string()
        }
        3 => {
            let n = s.read_u8().await? as usize;
            let mut a = vec![0u8; n];
            s.read_exact(&mut a).await?;
            String::from_utf8_lossy(&a).into_owned()
        }
        _ => return Err(Error::msg("socks: bad address type")),
    };
    let port = s.read_u16().await?;
    Ok(SocksReq { host, port, v4: false })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_url() {
        let p = ProxyUrl::parse("socks5://me:pw@127.0.0.1:1080").unwrap();
        assert_eq!((p.scheme.as_str(), p.host.as_str(), p.port, p.user.as_str(), p.pass.as_str()), ("socks5", "127.0.0.1", 1080, "me", "pw"));
        assert_eq!(ProxyUrl::parse("proxy:3128").unwrap().scheme, "socks5");
        assert_eq!(base64(b"user:pass"), "dXNlcjpwYXNz");
        assert_eq!(base64(b"ab"), "YWI=");
    }

    /// socks5 client against our own socks server, end to end.
    #[tokio::test]
    async fn socks_roundtrip() {
        let echo = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let echo_port = echo.local_addr().unwrap().port();
        tokio::spawn(async move {
            let (mut s, _) = echo.accept().await.unwrap();
            let mut b = [0u8; 4];
            s.read_exact(&mut b).await.unwrap();
            s.write_all(&b).await.unwrap();
        });
        let socks = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let socks_port = socks.local_addr().unwrap().port();
        tokio::spawn(async move {
            let (mut c, _) = socks.accept().await.unwrap();
            let req = socks_accept(&mut c).await.unwrap();
            let mut t = TcpStream::connect((req.host.as_str(), req.port)).await.unwrap();
            req.reply(&mut c, true).await.unwrap();
            tokio::io::copy_bidirectional(&mut c, &mut t).await.ok();
        });
        let mut s = dial(&format!("socks5://127.0.0.1:{socks_port}"), "127.0.0.1", echo_port).await.unwrap();
        s.write_all(b"ping").await.unwrap();
        let mut b = [0u8; 4];
        s.read_exact(&mut b).await.unwrap();
        assert_eq!(&b, b"ping");
    }
}
