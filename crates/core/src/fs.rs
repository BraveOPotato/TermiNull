//! One file-system API over local disk, SFTP and FTP, used by the sftp panel and
//! by transfers. Paths are always `/`-separated strings on the remote side.

use std::path::Path;
use std::pin::Pin;
use std::sync::Arc;
use std::time::UNIX_EPOCH;

use russh_sftp::client::SftpSession;
use russh_sftp::protocol::OpenFlags;
use serde::Serialize;
use tokio::io::{AsyncRead, AsyncWrite};

use crate::Result;

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub name: String,
    pub size: u64,
    /// ms since epoch
    pub modify_time: u64,
    pub access_time: u64,
    pub mode: u32,
    pub owner: Option<u32>,
    pub group: Option<u32>,
    pub is_directory: bool,
    pub is_symbolic_link: bool,
}

pub type Reader = Pin<Box<dyn AsyncRead + Send>>;
pub type Writer = Pin<Box<dyn AsyncWrite + Send>>;

#[derive(Clone)]
pub enum Fs {
    Local,
    Sftp(Arc<SftpSession>),
    Ftp(Arc<crate::ftp::Ftp>),
}

fn join(dir: &str, name: &str) -> String {
    if dir.ends_with('/') { format!("{dir}{name}") } else { format!("{dir}/{name}") }
}

impl Fs {
    pub fn join(&self, dir: &str, name: &str) -> String {
        match self {
            Fs::Local => Path::new(dir).join(name).to_string_lossy().into_owned(),
            Fs::Sftp(_) | Fs::Ftp(_) => join(dir, name),
        }
    }

    pub async fn home(&self) -> Result<String> {
        match self {
            Fs::Local => Ok(dirs::home_dir().unwrap_or_default().to_string_lossy().into_owned()),
            Fs::Sftp(s) => Ok(s.canonicalize(".").await?),
            Fs::Ftp(f) => f.home().await,
        }
    }

    pub async fn list(&self, path: &str) -> Result<Vec<FileEntry>> {
        match self {
            Fs::Local => {
                let mut out = vec![];
                let mut rd = tokio::fs::read_dir(path).await?;
                while let Some(e) = rd.next_entry().await? {
                    let name = e.file_name().to_string_lossy().into_owned();
                    // stat follows symlinks; fall back to lstat for broken ones
                    let link = e.file_type().await.map(|t| t.is_symlink()).unwrap_or(false);
                    let meta = match tokio::fs::metadata(e.path()).await {
                        Ok(m) => m,
                        Err(_) => match e.metadata().await {
                            Ok(m) => m,
                            Err(_) => continue,
                        },
                    };
                    out.push(local_entry(name, &meta, link));
                }
                Ok(out)
            }
            Fs::Sftp(s) => {
                let mut out = vec![];
                for e in s.read_dir(path).await? {
                    let name = e.file_name().to_string();
                    let m = e.metadata();
                    let link = m.is_symlink();
                    // resolve symlinks so links to dirs are navigable
                    let m = if link { s.metadata(join(path, &name)).await.unwrap_or(m) } else { m };
                    out.push(FileEntry {
                        name,
                        size: m.size.unwrap_or(0),
                        modify_time: m.mtime.unwrap_or(0) as u64 * 1000,
                        access_time: m.atime.unwrap_or(0) as u64 * 1000,
                        mode: m.permissions.unwrap_or(0),
                        owner: m.uid,
                        group: m.gid,
                        is_directory: m.is_dir(),
                        is_symbolic_link: link,
                    });
                }
                Ok(out)
            }
            Fs::Ftp(f) => f.list(path).await,
        }
    }

    pub async fn stat(&self, path: &str) -> Result<FileEntry> {
        let name = path.rsplit(['/', '\\']).next().unwrap_or(path).to_string();
        match self {
            Fs::Local => {
                let meta = tokio::fs::metadata(path).await?;
                let link = tokio::fs::symlink_metadata(path).await.map(|m| m.is_symlink()).unwrap_or(false);
                Ok(local_entry(name, &meta, link))
            }
            Fs::Sftp(s) => {
                let m = s.metadata(path).await?;
                Ok(FileEntry {
                    name,
                    size: m.size.unwrap_or(0),
                    modify_time: m.mtime.unwrap_or(0) as u64 * 1000,
                    access_time: m.atime.unwrap_or(0) as u64 * 1000,
                    mode: m.permissions.unwrap_or(0),
                    owner: m.uid,
                    group: m.gid,
                    is_directory: m.is_dir(),
                    is_symbolic_link: false,
                })
            }
            Fs::Ftp(f) => f.stat(path).await,
        }
    }

    pub async fn exists(&self, path: &str) -> bool {
        self.stat(path).await.is_ok()
    }

    pub async fn mkdir(&self, path: &str) -> Result<()> {
        match self {
            Fs::Local => Ok(tokio::fs::create_dir_all(path).await?),
            Fs::Sftp(s) => Ok(s.create_dir(path).await?),
            Fs::Ftp(f) => f.mkdir(path).await,
        }
    }

    pub async fn touch(&self, path: &str) -> Result<()> {
        match self {
            Fs::Local => {
                tokio::fs::OpenOptions::new().create(true).append(true).open(path).await?;
            }
            Fs::Sftp(s) => {
                s.open_with_flags(path, OpenFlags::CREATE | OpenFlags::WRITE | OpenFlags::APPEND).await?;
            }
            Fs::Ftp(_) => self.write_file(path, b"").await?,
        }
        Ok(())
    }

    pub async fn rename(&self, from: &str, to: &str) -> Result<()> {
        match self {
            Fs::Local => Ok(tokio::fs::rename(from, to).await?),
            Fs::Sftp(s) => Ok(s.rename(from, to).await?),
            Fs::Ftp(f) => f.rename(from, to).await,
        }
    }

    pub async fn chmod(&self, path: &str, mode: u32) -> Result<()> {
        match self {
            Fs::Local => {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    tokio::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).await?;
                }
                let _ = (path, mode);
                Ok(())
            }
            Fs::Sftp(s) => {
                let mut m = s.metadata(path).await?;
                m.permissions = Some(mode);
                Ok(s.set_metadata(path, m).await?)
            }
            Fs::Ftp(f) => f.chmod(path, mode).await,
        }
    }

    /// Recursive delete.
    pub async fn remove(&self, path: &str) -> Result<()> {
        match self {
            Fs::Local => {
                let m = tokio::fs::symlink_metadata(path).await?;
                if m.is_dir() {
                    tokio::fs::remove_dir_all(path).await?;
                } else {
                    tokio::fs::remove_file(path).await?;
                }
                Ok(())
            }
            Fs::Sftp(s) => {
                let m = s.symlink_metadata(path).await?;
                if !m.is_dir() {
                    return Ok(s.remove_file(path).await?);
                }
                // iterative post-order walk, avoids async recursion
                let (mut stack, mut dirs) = (vec![path.to_string()], vec![]);
                while let Some(dir) = stack.pop() {
                    for e in s.read_dir(&dir).await? {
                        let p = join(&dir, &e.file_name().to_string());
                        if e.file_type().is_dir() {
                            stack.push(p);
                        } else {
                            s.remove_file(p).await?;
                        }
                    }
                    dirs.push(dir);
                }
                for d in dirs.into_iter().rev() {
                    s.remove_dir(d).await?;
                }
                Ok(())
            }
            Fs::Ftp(f) => f.remove(path).await,
        }
    }

    pub async fn read_file(&self, path: &str) -> Result<Vec<u8>> {
        match self {
            Fs::Local => Ok(tokio::fs::read(path).await?),
            Fs::Sftp(s) => Ok(s.read(path).await?),
            Fs::Ftp(f) => {
                let mut out = vec![];
                tokio::io::AsyncReadExt::read_to_end(&mut f.reader(path).await?, &mut out).await?;
                Ok(out)
            }
        }
    }

    pub async fn write_file(&self, path: &str, data: &[u8]) -> Result<()> {
        match self {
            Fs::Local => Ok(tokio::fs::write(path, data).await?),
            Fs::Sftp(s) => {
                let mut f = s.open_with_flags(path, OpenFlags::CREATE | OpenFlags::TRUNCATE | OpenFlags::WRITE).await?;
                tokio::io::AsyncWriteExt::write_all(&mut f, data).await?;
                tokio::io::AsyncWriteExt::shutdown(&mut f).await?;
                Ok(())
            }
            Fs::Ftp(f) => {
                let mut w = f.writer(path).await?;
                tokio::io::AsyncWriteExt::write_all(&mut w, data).await?;
                tokio::io::AsyncWriteExt::shutdown(&mut w).await?;
                Ok(())
            }
        }
    }

    pub async fn reader(&self, path: &str) -> Result<Reader> {
        Ok(match self {
            Fs::Local => Box::pin(tokio::fs::File::open(path).await?),
            Fs::Sftp(s) => Box::pin(s.open(path).await?),
            Fs::Ftp(f) => f.reader(path).await?,
        })
    }

    pub async fn writer(&self, path: &str) -> Result<Writer> {
        Ok(match self {
            Fs::Local => Box::pin(tokio::fs::File::create(path).await?),
            Fs::Sftp(s) => Box::pin(s.open_with_flags(path, OpenFlags::CREATE | OpenFlags::TRUNCATE | OpenFlags::WRITE).await?),
            Fs::Ftp(f) => f.writer(path).await?,
        })
    }
}

fn ms(t: std::io::Result<std::time::SystemTime>) -> u64 {
    t.ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn local_entry(name: String, m: &std::fs::Metadata, link: bool) -> FileEntry {
    #[cfg(unix)]
    let (mode, owner, group) = {
        use std::os::unix::fs::MetadataExt;
        (m.mode(), Some(m.uid()), Some(m.gid()))
    };
    #[cfg(not(unix))]
    let (mode, owner, group) = (if m.is_dir() { 0o40755 } else { 0o100644 }, None, None);
    FileEntry {
        name,
        size: m.len(),
        modify_time: ms(m.modified()),
        access_time: ms(m.accessed()),
        mode,
        owner,
        group,
        is_directory: m.is_dir(),
        is_symbolic_link: link,
    }
}

/// Bytes under a local folder (the info modal's folder size). Symlinks are
/// counted as links, not followed.
pub fn local_dir_size(path: &Path) -> u64 {
    let Ok(rd) = std::fs::read_dir(path) else { return 0 };
    rd.flatten()
        .map(|e| match e.metadata() {
            Ok(m) if m.is_dir() => local_dir_size(&e.path()),
            Ok(m) => m.len(),
            Err(_) => 0,
        })
        .sum()
}
