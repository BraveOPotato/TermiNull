//! FTP / explicit FTPS as an [`crate::fs::Fs`] backend (electerm session-ftp.js).
//!
//! Like electerm, every operation opens its own logged-in connection: FTP's
//! control channel runs one command at a time, and this lets listings,
//! transfers and edits run side by side without a queue.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::{Duration, UNIX_EPOCH};

use serde::Deserialize;
use suppaftp::list::File;
use suppaftp::tokio::{AsyncRustlsConnector, AsyncRustlsFtpStream};
use suppaftp::types::FileType;
use suppaftp::FtpError;
use tokio::io::AsyncWrite;

use crate::fs::{FileEntry, Reader, Writer};
use crate::{Error, Result};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FtpOptions {
    pub host: String,
    #[serde(default = "port")]
    pub port: u16,
    #[serde(default)]
    pub user: String,
    #[serde(default)]
    pub password: String,
    /// explicit FTPS (AUTH TLS)
    #[serde(default)]
    pub secure: bool,
    /// file name encoding, e.g. gbk
    #[serde(default)]
    pub encode: String,
    #[serde(default)]
    pub proxy: String,
}

fn port() -> u16 {
    21
}

impl From<FtpError> for Error {
    fn from(e: FtpError) -> Self {
        Error::Msg(format!("ftp: {e}"))
    }
}

/// non-utf8 server encodings (electerm's iconv step)
#[derive(Debug)]
struct Enc(&'static encoding_rs::Encoding);

impl suppaftp::Encoding for Enc {
    fn decode(&self, b: &[u8]) -> String {
        self.0.decode(b).0.into_owned()
    }
    fn encode(&self, s: &str) -> std::io::Result<Vec<u8>> {
        Ok(self.0.encode(s).0.into_owned())
    }
}

pub struct Ftp {
    opts: FtpOptions,
}

type Conn = AsyncRustlsFtpStream;

impl Ftp {
    /// connects once to check the options
    pub async fn open(opts: FtpOptions) -> Result<Self> {
        let me = Ftp { opts };
        me.conn().await?.quit().await.ok();
        Ok(me)
    }

    async fn conn(&self) -> Result<Conn> {
        let o = &self.opts;
        let tcp = crate::proxy::dial(&o.proxy, &o.host, o.port);
        let tcp = tokio::time::timeout(Duration::from_secs(20), tcp).await.map_err(|_| Error::msg("ftp: connect timeout"))??;
        let mut c = Conn::connect_with_stream(tcp).await?;
        if !o.proxy.is_empty() {
            // passive data connections go through the proxy too
            let proxy = o.proxy.clone();
            c = c.passive_stream_builder(move |addr| {
                let proxy = proxy.clone();
                Box::pin(async move {
                    crate::proxy::dial(&proxy, &addr.ip().to_string(), addr.port())
                        .await
                        .map_err(|e| FtpError::ConnectionError(std::io::Error::other(e.to_string())))
                })
            });
        }
        if o.secure {
            let cfg = rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::aws_lc_rs::default_provider()))
                .with_safe_default_protocol_versions()
                .map_err(|e| Error::msg(e.to_string()))?;
            let cfg = rustls_platform_verifier::BuilderVerifierExt::with_platform_verifier(cfg)
                .map_err(|e| Error::msg(e.to_string()))?
                .with_no_client_auth();
            let tls = AsyncRustlsConnector::from(tokio_rustls::TlsConnector::from(Arc::new(cfg)));
            c = c.into_secure(tls, &o.host).await?;
        }
        let user = if o.user.is_empty() { "anonymous" } else { &o.user };
        let pass = if o.user.is_empty() && o.password.is_empty() { "guest" } else { &o.password };
        c.login(user, pass).await?;
        match encoding_rs::Encoding::for_label(o.encode.as_bytes()) {
            Some(e) if e != encoding_rs::UTF_8 => c.set_encoding(Enc(e)).await,
            _ => {
                // like basic-ftp; servers that don't know it just say so
                c.custom_command("OPTS UTF8 ON", &[suppaftp::Status::CommandOk]).await.ok();
            }
        }
        c.transfer_type(FileType::Binary).await?;
        Ok(c)
    }

    pub async fn home(&self) -> Result<String> {
        Ok(self.conn().await?.pwd().await?)
    }

    pub async fn list(&self, path: &str) -> Result<Vec<FileEntry>> {
        let mut c = self.conn().await?;
        let lines = c.list(Some(path)).await?;
        c.quit().await.ok();
        Ok(lines.iter().filter_map(|l| File::try_from(l.as_str()).ok()).filter(|f| f.name() != "." && f.name() != "..").map(entry).collect())
    }

    pub async fn stat(&self, path: &str) -> Result<FileEntry> {
        let trimmed = path.trim_end_matches('/');
        let (dir, name) = match trimmed.rsplit_once('/') {
            Some(("", n)) => ("/", n),
            Some((d, n)) => (d, n),
            None => (".", trimmed),
        };
        if name.is_empty() {
            return Ok(FileEntry { name: "/".into(), size: 0, modify_time: 0, access_time: 0, mode: 0o40755, owner: None, group: None, is_directory: true, is_symbolic_link: false });
        }
        self.list(dir).await?.into_iter().find(|e| e.name == name).ok_or_else(|| Error::msg(format!("{path}: no such file")))
    }

    pub async fn mkdir(&self, path: &str) -> Result<()> {
        Ok(self.conn().await?.mkdir(path).await?)
    }

    pub async fn rename(&self, from: &str, to: &str) -> Result<()> {
        Ok(self.conn().await?.rename(from, to).await?)
    }

    pub async fn chmod(&self, path: &str, mode: u32) -> Result<()> {
        self.conn().await?.site(format!("CHMOD {:o} {path}", mode & 0o7777)).await?;
        Ok(())
    }

    /// recursive, iterative post-order (as for sftp)
    pub async fn remove(&self, path: &str) -> Result<()> {
        let mut c = self.conn().await?;
        if !self.stat(path).await?.is_directory {
            return Ok(c.rm(path).await?);
        }
        let (mut stack, mut dirs) = (vec![path.to_string()], vec![]);
        while let Some(dir) = stack.pop() {
            let lines = c.list(Some(&dir)).await?;
            for f in lines.iter().filter_map(|l| File::try_from(l.as_str()).ok()) {
                if f.name() == "." || f.name() == ".." {
                    continue;
                }
                let p = format!("{}/{}", dir.trim_end_matches('/'), f.name());
                if f.is_directory() { stack.push(p) } else { c.rm(&p).await? }
            }
            dirs.push(dir);
        }
        for d in dirs.into_iter().rev() {
            c.rmdir(&d).await?;
        }
        Ok(())
    }

    pub async fn reader(&self, path: &str) -> Result<Reader> {
        let mut c = self.conn().await?;
        // the stream keeps the control connection alive; dropping it ends the transfer
        Ok(Box::pin(c.retr_as_stream(path).await?))
    }

    pub async fn writer(&self, path: &str) -> Result<Writer> {
        let mut c = self.conn().await?;
        Ok(Box::pin(Upload::Open(c.put_with_stream(path).await?)))
    }
}

type Transfer = suppaftp::tokio::TransferStream<suppaftp::tokio::AsyncRustlsStream>;
type Finish = Pin<Box<dyn Future<Output = suppaftp::FtpResult<()>> + Send>>;

/// shutdown waits for the server's "transfer complete", so the file is there when it returns
enum Upload {
    Open(Transfer),
    Finishing(Finish),
    Done,
}

impl AsyncWrite for Upload {
    fn poll_write(self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<std::io::Result<usize>> {
        match self.get_mut() {
            Upload::Open(t) => Pin::new(t).poll_write(cx, buf),
            _ => Poll::Ready(Err(std::io::ErrorKind::BrokenPipe.into())),
        }
    }
    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            Upload::Open(t) => Pin::new(t).poll_flush(cx),
            _ => Poll::Ready(Ok(())),
        }
    }
    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        let me = self.get_mut();
        if let Upload::Open(_) = me {
            let Upload::Open(t) = std::mem::replace(me, Upload::Done) else { unreachable!() };
            *me = Upload::Finishing(Box::pin(t.finish()));
        }
        match me {
            Upload::Finishing(f) => {
                let r = std::task::ready!(f.as_mut().poll(cx));
                *me = Upload::Done;
                Poll::Ready(r.map_err(|e| std::io::Error::other(e.to_string())))
            }
            _ => Poll::Ready(Ok(())),
        }
    }
}

fn entry(f: File) -> FileEntry {
    use suppaftp::list::PosixPexQuery::{Group, Others, Owner};
    let mut mode = 0;
    for (shift, who) in [(6, Owner), (3, Group), (0, Others)] {
        mode |= ((f.can_read(who) as u32) << 2 | (f.can_write(who) as u32) << 1 | f.can_execute(who) as u32) << shift;
    }
    mode |= if f.is_directory() { 0o40000 } else if f.is_symlink() { 0o120000 } else { 0o100000 };
    let ms = f.modified().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
    FileEntry {
        name: f.name().to_string(),
        size: f.size() as u64,
        modify_time: ms,
        access_time: ms,
        mode,
        owner: f.uid(),
        group: f.gid(),
        is_directory: f.is_directory(),
        is_symbolic_link: f.is_symlink(),
    }
}

#[cfg(test)]
mod tests {
    use crate::fs::Fs;

    /// needs a server: TERMINULL_FTP_TEST=host:port:user:pass (writes under /terminull-ftp-test)
    #[tokio::test]
    async fn roundtrip() {
        let Ok(spec) = std::env::var("TERMINULL_FTP_TEST") else { return };
        let p: Vec<&str> = spec.split(':').collect();
        let opts = super::FtpOptions {
            host: p[0].into(), port: p[1].parse().unwrap(), user: p[2].into(), password: p[3].into(),
            secure: false, encode: String::new(), proxy: String::new(),
        };
        let fs = Fs::Ftp(std::sync::Arc::new(super::Ftp::open(opts).await.unwrap()));
        let home = fs.home().await.unwrap();
        let dir = fs.join(&home, "terminull-ftp-test");
        fs.mkdir(&dir).await.unwrap();
        fs.mkdir(&fs.join(&dir, "sub")).await.unwrap();
        let f = fs.join(&dir, "sub/x.bin");
        let data = vec![9u8; 700_000];
        fs.write_file(&f, &data).await.unwrap();
        assert!(fs.read_file(&f).await.unwrap() == data, "read back differs");
        let st = fs.stat(&f).await.unwrap();
        assert_eq!(st.size, 700_000);
        assert!(!st.is_directory);
        fs.rename(&f, &fs.join(&dir, "sub/y.bin")).await.unwrap();
        assert!(fs.list(&fs.join(&dir, "sub")).await.unwrap().iter().any(|e| e.name == "y.bin"));
        fs.touch(&fs.join(&dir, "empty")).await.unwrap();
        fs.remove(&dir).await.unwrap();
        assert!(!fs.exists(&dir).await);
    }
}
