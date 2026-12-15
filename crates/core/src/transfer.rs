//! Copy files/folders between any two [`Fs`] (upload, download, local copy,
//! remote-to-remote) with throttled progress and cancellation.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::fs::Fs;
use crate::{Error, Result};

const CHUNK: usize = 256 * 1024;
const TICK: Duration = Duration::from_millis(150);

/// Copy `from` (file or directory) to `to`. `progress(done, total)` is called
/// at most every 150ms plus once at the end.
pub async fn copy(
    src: &Fs,
    from: &str,
    dst: &Fs,
    to: &str,
    cancel: &AtomicBool,
    progress: impl Fn(u64, u64),
) -> Result<()> {
    // Plan first so the total size is known up front.
    let mut files = vec![]; // (src, dst, size)
    let mut dirs = vec![];
    let root = src.stat(from).await?;
    if root.is_directory {
        let mut stack = vec![(from.to_string(), to.to_string())];
        while let Some((s, d)) = stack.pop() {
            dirs.push(d.clone());
            for e in src.list(&s).await? {
                let (sp, dp) = (src.join(&s, &e.name), dst.join(&d, &e.name));
                if e.is_directory {
                    if !e.is_symbolic_link {
                        stack.push((sp, dp));
                    }
                } else {
                    files.push((sp, dp, e.size));
                }
            }
        }
    } else {
        files.push((from.to_string(), to.to_string(), root.size));
    }

    let total: u64 = files.iter().map(|f| f.2).sum();
    for d in &dirs {
        if !dst.exists(d).await {
            dst.mkdir(d).await?;
        }
    }

    let mut done = 0u64;
    let mut last = Instant::now();
    let mut buf = vec![0u8; CHUNK];
    for (s, d, _) in files {
        let mut r = src.reader(&s).await?;
        let mut w = dst.writer(&d).await?;
        loop {
            if cancel.load(Ordering::Relaxed) {
                return Err(Error::msg("cancelled"));
            }
            let n = r.read(&mut buf).await?;
            if n == 0 {
                break;
            }
            w.write_all(&buf[..n]).await?;
            done += n as u64;
            if last.elapsed() >= TICK {
                progress(done, total);
                last = Instant::now();
            }
        }
        w.shutdown().await?;
    }
    progress(done, total);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn copies_tree_locally() {
        let base = std::env::temp_dir().join(format!("terminull-tx-{}", uuid::Uuid::new_v4()));
        let src = base.join("src");
        std::fs::create_dir_all(src.join("sub")).unwrap();
        std::fs::write(src.join("a.txt"), b"hello").unwrap();
        std::fs::write(src.join("sub/b.bin"), vec![7u8; 300_000]).unwrap();
        let dst = base.join("dst");
        let last = std::sync::Mutex::new((0, 0));
        copy(&Fs::Local, src.to_str().unwrap(), &Fs::Local, dst.to_str().unwrap(), &AtomicBool::new(false), |d, t| {
            *last.lock().unwrap() = (d, t)
        })
        .await
        .unwrap();
        assert_eq!(std::fs::read(dst.join("a.txt")).unwrap(), b"hello");
        assert_eq!(std::fs::read(dst.join("sub/b.bin")).unwrap().len(), 300_000);
        assert_eq!(*last.lock().unwrap(), (300_005, 300_005));
        std::fs::remove_dir_all(base).unwrap();
    }
}
