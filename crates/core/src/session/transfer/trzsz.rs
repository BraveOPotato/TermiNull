//! trzsz (`trz` / `tsz` on the remote side; electerm app/server/trzsz.js),
//! client side of protocol version 1 (trzsz-go transfer.go): stop-and-wait
//! line frames `#TYPE:payload\n`, the payload base64(zlib(bytes)) for
//! strings and data, plain for integers; every frame is answered by `#SUCC:`.
//!
//! The remote announces itself with `::TRZSZ:TRANSFER:<mode>:<version>:<id>`:
//! `S` = it sends (we pick a folder), `R` = it receives (we pick files),
//! `D` = it receives directories (`trz -d`, we pick folders). With the
//! remote's `directory` config, names travel as JSON `{path_id, path_name,
//! is_dir, size, perm}` and folders as entries of their own.
//! `F` (auto upload) is not offered.
//!
//! ponytail: protocol 1 waits for every chunk's SUCC (~1.5 MB/s locally);
//! protocol 2+ pipelining (trzsz-go pipeline.go) is the upgrade if that hurts.

use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use std::time::{Duration, Instant};

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use flate2::{read::ZlibDecoder, write::ZlibEncoder, Compression};
use regex::bytes::Regex;

use super::{safe_name, unique_path, Current, Io};

static TRIGGER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"::TRZSZ:TRANSFER:([SRD]):\d+\.\d+\.\d+(?::\d+)?(?::\d+)?").unwrap());

/// Where a trigger sits in `data` (from the `::`, to its end) and its mode (`S`, `R`, `D`).
pub(super) fn find_trigger(data: &[u8]) -> Option<(usize, usize, u8)> {
    let c = TRIGGER.captures_iter(data).last()?;
    let m = c.get(0)?;
    Some((m.start(), m.end(), c[1][0]))
}

/// A file or folder as `trz -d` / `tsz -d` describe it (trzsz-go comm.go sourceFile).
#[derive(serde::Serialize, serde::Deserialize, Debug)]
struct Entry {
    path_id: usize,
    path_name: Vec<String>,
    is_dir: bool,
    #[serde(default)]
    size: u64,
    #[serde(default)]
    perm: Option<u32>,
}

/// The folders and files under `roots`, parents first.
fn walk(roots: &[PathBuf]) -> Result<Vec<(Entry, PathBuf)>, String> {
    fn add(id: usize, p: &Path, rel: Vec<String>, out: &mut Vec<(Entry, PathBuf)>, seen: &mut Vec<PathBuf>) -> Result<(), String> {
        let md = std::fs::metadata(p).map_err(|e| format!("{}: {e}", p.display()))?;
        #[cfg(unix)]
        let perm = Some(std::os::unix::fs::PermissionsExt::mode(&md.permissions()) & 0o777);
        #[cfg(not(unix))]
        let perm = None;
        if !md.is_dir() {
            if !md.is_file() {
                return Err(format!("Not a regular file: {}", p.display()));
            }
            out.push((Entry { path_id: id, path_name: rel, is_dir: false, size: md.len(), perm }, p.to_path_buf()));
            return Ok(());
        }
        let real = std::fs::canonicalize(p).map_err(|e| e.to_string())?;
        if seen.contains(&real) {
            return Err(format!("Duplicate link: {}", p.display()));
        }
        seen.push(real);
        out.push((Entry { path_id: id, path_name: rel.clone(), is_dir: true, size: 0, perm }, p.to_path_buf()));
        let mut kids: Vec<_> = std::fs::read_dir(p).map_err(|e| format!("{}: {e}", p.display()))?.flatten().map(|e| e.path()).collect();
        kids.sort();
        for k in kids {
            let mut r = rel.clone();
            r.push(k.file_name().unwrap_or_default().to_string_lossy().into_owned());
            add(id, &k, r, out, seen)?;
        }
        Ok(())
    }
    let mut out = Vec::new();
    for (id, p) in roots.iter().enumerate() {
        let name = p.file_name().unwrap_or_default().to_string_lossy().into_owned();
        add(id, p, vec![name], &mut out, &mut Vec::new())?;
    }
    Ok(out)
}

/// A path component from the remote: no separators, no `.` / `..`.
fn component_ok(c: &str) -> bool {
    !c.is_empty() && c != "." && c != ".." && !c.contains(['/', '\\', '\0'])
}

/// The answer to a trigger: `confirm: false` = the user cancelled.
pub(super) fn action(confirm: bool) -> Vec<u8> {
    let act = serde_json::json!({
        "lang": "rs", "version": "1.1.6", "confirm": confirm, "newline": "\n",
        "protocol": 1, "binary": false, "support_dir": true,
    });
    frame("ACT", &encode(act.to_string().as_bytes()))
}

fn frame(typ: &str, payload: &str) -> Vec<u8> {
    format!("#{typ}:{payload}\n").into_bytes()
}

fn encode(data: &[u8]) -> String {
    let mut z = ZlibEncoder::new(Vec::new(), Compression::default());
    let _ = z.write_all(data);
    B64.encode(z.finish().unwrap_or_default())
}

fn decode(s: &str) -> Result<Vec<u8>, String> {
    let z = B64.decode(s.trim()).map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    ZlibDecoder::new(&z[..]).read_to_end(&mut out).map_err(|e| e.to_string())?;
    Ok(out)
}

fn saved(names: &[String], dir: &str) -> String {
    let what = if names.len() > 1 { "files/directories" } else { "file/directory" };
    let to = if dir.is_empty() { String::new() } else { format!(" to {dir}") };
    format!("Saved {} {what}{to}{}", names.len(), names.iter().map(|n| format!("\r\n- {n}")).collect::<String>())
}

/// `Remote`: the peer failed or quit (it already knows); `Local`: tell it.
enum Fail {
    Remote(String),
    Local(String),
}

impl From<String> for Fail {
    fn from(e: String) -> Self {
        Fail::Local(e)
    }
}

impl From<&str> for Fail {
    fn from(e: &str) -> Self {
        Fail::Local(e.into())
    }
}

type R<T> = Result<T, Fail>;

struct Config {
    /// the largest chunk the remote takes
    max_chunk: usize,
    /// names are JSON entries, folders included (`-d`)
    directory: bool,
}

/// Line reader over the wire.
#[derive(Default)]
struct Lines {
    buf: Vec<u8>,
    ticks: u32,
}

impl Io<'_> {
    fn trz_send(&self, typ: &str, payload: &str) {
        self.to_remote(frame(typ, payload));
    }

    fn trz_line(&self, l: &mut Lines) -> R<Vec<u8>> {
        loop {
            if let Some(i) = l.buf.iter().position(|b| *b == b'\n') {
                let mut line: Vec<u8> = l.buf.drain(..=i).collect();
                line.pop();
                if line.last() == Some(&b'\r') {
                    line.pop();
                }
                return Ok(line);
            }
            if self.cancelled() {
                return Err("Stopped".into());
            }
            if let Some(b) = self.wait(&mut l.ticks).map_err(|e| if e == "cancelled" { "Stopped".into() } else { e })? {
                l.buf.extend_from_slice(&b);
            }
        }
    }

    /// The payload of the next `#typ:` frame; with `junk`, other lines before it are skipped.
    fn trz_recv(&self, l: &mut Lines, typ: &str, junk: bool) -> R<String> {
        let tag = format!("#{typ}:");
        loop {
            let line = String::from_utf8_lossy(&self.trz_line(l)?).into_owned();
            if let Some(i) = line.rfind(&tag) {
                return Ok(line[i + tag.len()..].to_string());
            }
            for end in ["#FAIL:", "#fail:", "#EXIT:"] {
                if let Some(i) = line.find(end) {
                    let msg = &line[i + end.len()..];
                    return Err(Fail::Remote(decode(msg).map(|m| String::from_utf8_lossy(&m).into_owned()).unwrap_or(msg.into())));
                }
            }
            if !junk {
                return Err(format!("expected {typ}, got: {}", line.chars().take(80).collect::<String>()).into());
            }
        }
    }

    fn trz_recv_str(&self, l: &mut Lines, typ: &str) -> R<String> {
        Ok(String::from_utf8_lossy(&decode(&self.trz_recv(l, typ, false)?)?).into_owned())
    }

    fn trz_recv_int(&self, l: &mut Lines, typ: &str) -> R<u64> {
        self.trz_recv(l, typ, false)?.trim().parse().map_err(|_| format!("bad {typ}").into())
    }

    fn trz_check_int(&self, l: &mut Lines, expect: u64) -> R<()> {
        let got = self.trz_recv_int(l, "SUCC")?;
        if got == expect { Ok(()) } else { Err(format!("check [{got}] <> [{expect}]").into()) }
    }

    /// Run a session; a local failure is reported to the remote, which then prints it.
    fn trz_session(&mut self, run: impl FnOnce(&mut Self, &mut Lines) -> R<()>) -> super::Res<()> {
        let mut l = Lines::default();
        self.to_remote(action(true));
        match run(self, &mut l) {
            Ok(()) => Ok(()),
            Err(Fail::Remote(m)) => Err(m),
            Err(Fail::Local(m)) => {
                self.trz_send("fail", &encode(m.as_bytes()));
                Err(m)
            }
        }
    }

    pub(super) fn trzsz_download(&mut self, dir: &Path) -> super::Res<()> {
        self.trz_session(|io, l| {
            let cfg = io.trz_config(l)?;
            let num = io.trz_recv_int(l, "NUM")?;
            io.trz_send("SUCC", &num.to_string());
            let mut names: Vec<String> = Vec::new();
            // path_id -> the local name of its top folder / file
            let mut roots: std::collections::HashMap<usize, String> = Default::default();
            for _ in 0..num {
                let name = io.trz_recv_str(l, "NAME")?;
                let (path, local) = if cfg.directory {
                    let e: Entry = serde_json::from_str(&name).map_err(|e| format!("bad name: {e}"))?;
                    if e.path_name.is_empty() || !e.path_name.iter().all(|c| component_ok(c)) {
                        return Err(format!("Invalid file name: {name}").into());
                    }
                    let top = roots.entry(e.path_id).or_insert_with(|| {
                        unique_path(dir, &safe_name(&e.path_name[0])).file_name().unwrap_or_default().to_string_lossy().into_owned()
                    }).clone();
                    let mut path = dir.join(&top);
                    path.extend(&e.path_name[1..]);
                    if e.is_dir {
                        std::fs::create_dir_all(&path).map_err(|err| format!("{}: {err}", path.display()))?;
                        io.trz_send("SUCC", &encode(top.as_bytes()));
                        if !names.contains(&top) {
                            names.push(top);
                        }
                        continue;
                    }
                    if let Some(parent) = path.parent() {
                        std::fs::create_dir_all(parent).map_err(|err| format!("{}: {err}", parent.display()))?;
                    }
                    (path, top)
                } else {
                    let path = unique_path(dir, &safe_name(&name));
                    let local = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                    (path, local)
                };
                let file = File::create(&path).map_err(|e| format!("{}: {e}", path.display()))?;
                io.trz_send("SUCC", &encode(local.as_bytes()));
                let size = io.trz_recv_int(l, "SIZE")?;
                io.trz_send("SUCC", &size.to_string());
                let shown = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
                let mut c = Current { file, name: shown, path, size, done: 0 };
                let mut md5 = md5::Context::new();
                while c.done < size {
                    let data = decode(&io.trz_recv(l, "DATA", false)?)?;
                    c.file.write_all(&data).map_err(|e| e.to_string())?;
                    md5.consume(&data);
                    c.done += data.len() as u64;
                    io.progress(&c, false);
                    io.trz_send("SUCC", &data.len().to_string());
                }
                let digest = md5.finalize().0;
                if decode(&io.trz_recv(l, "MD5", false)?)? != digest {
                    return Err("Check MD5 failed".into());
                }
                io.trz_send("SUCC", &encode(&digest));
                io.progress(&c, true);
                if !names.contains(&local) {
                    names.push(local);
                }
            }
            io.trz_send("EXIT", &encode(saved(&names, &dir.to_string_lossy()).as_bytes()));
            Ok(())
        })
    }

    pub(super) fn trzsz_upload(&mut self, files: Vec<PathBuf>) -> super::Res<()> {
        self.trz_session(|io, l| {
            let cfg = io.trz_config(l)?;
            let max_chunk = cfg.max_chunk;
            let entries = walk(&files)?;
            if let Some((_, p)) = entries.iter().find(|e| !cfg.directory && e.0.is_dir) {
                return Err(format!("Is a directory: {}", p.display()).into());
            }
            io.trz_send("NUM", &entries.len().to_string());
            io.trz_check_int(l, entries.len() as u64)?;
            let mut names = Vec::new();
            let mut chunk = 1024;
            for (entry, p) in entries {
                let name = if cfg.directory { serde_json::to_string(&entry).map_err(|e| e.to_string())? } else { entry.path_name[0].clone() };
                io.trz_send("NAME", &encode(name.as_bytes()));
                let remote = io.trz_recv_str(l, "SUCC")?;
                if entry.is_dir {
                    if !names.contains(&remote) {
                        names.push(remote);
                    }
                    continue;
                }
                let mut c = io.open(&p)?;
                io.trz_send("SIZE", &c.size.to_string());
                io.trz_check_int(l, c.size)?;
                let mut md5 = md5::Context::new();
                let mut buf = Vec::with_capacity(chunk);
                while c.done < c.size {
                    let started = Instant::now();
                    buf.clear();
                    (&mut c.file).take(chunk as u64).read_to_end(&mut buf).map_err(|e| e.to_string())?;
                    if buf.is_empty() {
                        return Err(format!("{}: shorter than its size", c.path.display()).into());
                    }
                    io.trz_send("DATA", &encode(&buf));
                    md5.consume(&buf);
                    io.trz_check_int(l, buf.len() as u64)?;
                    c.done += buf.len() as u64;
                    io.progress(&c, false);
                    // trzsz-go: grow while a round trip stays quick
                    if buf.len() == chunk && started.elapsed() < Duration::from_millis(500) {
                        chunk = (chunk * 2).min(max_chunk);
                    }
                }
                let digest = md5.finalize().0;
                io.trz_send("MD5", &encode(&digest));
                if decode(&io.trz_recv(l, "SUCC", false)?)? != digest {
                    return Err("Check MD5 failed".into());
                }
                io.progress(&c, true);
                if !names.contains(&remote) {
                    names.push(remote);
                }
            }
            io.trz_send("EXIT", &encode(saved(&names, "").as_bytes()));
            Ok(())
        })
    }

    /// The remote's config (after our ACT).
    fn trz_config(&mut self, l: &mut Lines) -> R<Config> {
        let cfg = decode(&self.trz_recv(l, "CFG", true)?)?;
        let cfg: serde_json::Value = serde_json::from_slice(&cfg).map_err(|e| e.to_string())?;
        Ok(Config {
            max_chunk: cfg["bufsize"].as_u64().unwrap_or(10 << 20).clamp(1024, 1 << 20) as usize,
            directory: cfg["directory"].as_bool().unwrap_or(false),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames() {
        assert_eq!(decode(&encode(b"hello")).unwrap(), b"hello");
        let t = b"x\x1b[s::TRZSZ:TRANSFER:S:1.2.1:1234567890123:0\r\n";
        let (start, end, mode) = find_trigger(t).unwrap();
        assert_eq!((start, &t[end..], mode), (4, &b"\r\n"[..], b'S'));
        assert!(find_trigger(b"::TRZSZ:TRANSFER:F:1.2.1:1").is_none());
        assert_eq!(saved(&["a".into(), "b".into()], "/d"), "Saved 2 files/directories to /d\r\n- a\r\n- b");
        assert!(component_ok("a.txt") && !component_ok("..") && !component_ok("a/b") && !component_ok(""));
    }

    #[test]
    fn walk_dirs() {
        let d = std::env::temp_dir().join(format!("trz-walk-{}", std::process::id()));
        std::fs::create_dir_all(d.join("top/sub")).unwrap();
        std::fs::write(d.join("top/sub/f"), b"xy").unwrap();
        std::fs::write(d.join("top/a"), b"z").unwrap();
        let w = walk(&[d.join("top")]).unwrap();
        let names: Vec<_> = w.iter().map(|(e, _)| (e.path_name.join("/"), e.is_dir, e.size)).collect();
        assert_eq!(names, [("top".into(), true, 0), ("top/a".into(), false, 1), ("top/sub".into(), true, 0), ("top/sub/f".into(), false, 2)]);
        std::fs::remove_dir_all(&d).unwrap();
    }
}
