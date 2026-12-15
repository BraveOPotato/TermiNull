//! Put a `terminull` command on PATH that starts this app.
//!
//! - Linux: a symlink to the binary (or to `$APPIMAGE`: the binary itself lives
//!   in a mount that disappears on exit).
//! - macOS: a one-line `exec` wrapper script; a symlink makes the bundle resolve
//!   its resources relative to the link.
//! - Windows: `terminull.cmd` in a per-user folder that is appended to the user PATH.
//!
//! A `terminull` that is not ours (a regular file, e.g. another program of that name)
//! is reported as `blocked` and never overwritten.

use serde::Serialize;
use std::path::{Path, PathBuf};

pub const NAME: &str = if cfg!(windows) { "terminull.cmd" } else { "terminull" };

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// points at this app
    pub installed: bool,
    /// ours, but points at another build / location
    pub stale: bool,
    /// a foreign `terminull` is in the way
    pub blocked: bool,
    pub bin_dir: String,
    pub in_path: bool,
}

/// what the command should start
fn target() -> std::io::Result<PathBuf> {
    match std::env::var_os("APPIMAGE") {
        Some(p) if cfg!(target_os = "linux") => Ok(p.into()),
        _ => std::env::current_exe(),
    }
}

fn candidates() -> Vec<PathBuf> {
    let home = dirs::home_dir().unwrap_or_default();
    if cfg!(windows) {
        return dirs::data_local_dir().map(|d| d.join("TermiNull").join("bin")).into_iter().collect();
    }
    let mut v = vec![PathBuf::from("/usr/local/bin")];
    if cfg!(target_os = "macos") {
        v.push("/opt/homebrew/bin".into());
    }
    v.extend([home.join(".local/bin"), home.join("bin")]);
    v
}

#[cfg_attr(target_os = "linux", allow(dead_code))]
fn wrapper(target: &Path) -> String {
    let t = target.display().to_string();
    if cfg!(windows) {
        format!("@echo off\r\nstart \"\" \"{t}\" %*\r\n")
    } else {
        format!("#!/bin/sh\nexec \"{}\" \"$@\"\n", t.replace('"', "\\\""))
    }
}

/// Some(points_at) when `file` is an entry we wrote; None when foreign or absent
fn ours(file: &Path) -> Option<String> {
    let meta = std::fs::symlink_metadata(file).ok()?;
    if meta.file_type().is_symlink() {
        return Some(std::fs::read_link(file).ok()?.display().to_string());
    }
    let s = std::fs::read_to_string(file).ok()?;
    if s.len() > 512 {
        return None;
    }
    let start = s.find('"')? + 1;
    let start = if cfg!(windows) { start + s[start..].find('"')? + 3 } else { start };
    let end = start + s[start..].find('"')?;
    (s.contains("exec \"") || s.contains("start \"\"")).then(|| s[start..end].to_string())
}

fn in_path(dir: &Path) -> bool {
    std::env::var_os("PATH").is_some_and(|p| std::env::split_paths(&p).any(|d| d == dir))
        || (cfg!(windows) && win_user_path().is_some_and(|p| p.split(';').any(|d| Path::new(d) == dir)))
}

pub fn status() -> Status {
    let target = target().map(|t| t.display().to_string()).unwrap_or_default();
    let cands = candidates();
    for dir in &cands {
        let file = dir.join(NAME);
        if std::fs::symlink_metadata(&file).is_err() {
            continue;
        }
        let points = ours(&file);
        return Status {
            installed: points.as_deref() == Some(&target),
            stale: points.as_ref().is_some_and(|p| *p != target),
            blocked: points.is_none(),
            in_path: in_path(dir),
            bin_dir: dir.display().to_string(),
        };
    }
    let dir = pick_dir(&cands);
    Status { in_path: in_path(&dir), bin_dir: dir.display().to_string(), ..Default::default() }
}

fn writable(dir: &Path) -> bool {
    let probe = dir.join(".terminull-write-test");
    let ok = std::fs::write(&probe, b"").is_ok();
    let _ = std::fs::remove_file(probe);
    ok
}

/// first existing writable dir; else the first one under home (created on install)
fn pick_dir(cands: &[PathBuf]) -> PathBuf {
    let home = dirs::home_dir().unwrap_or_default();
    cands.iter().find(|d| d.is_dir() && writable(d))
        .or_else(|| cands.iter().find(|d| d.starts_with(&home) || cfg!(windows)))
        .cloned()
        .unwrap_or_default()
}

pub fn install() -> crate::Result<Status> {
    let s = status();
    if s.blocked {
        return Err(crate::Error::msg(format!("{} exists and is not from TermiNull", Path::new(&s.bin_dir).join(NAME).display())));
    }
    let dir = PathBuf::from(&s.bin_dir);
    std::fs::create_dir_all(&dir)?;
    let file = dir.join(NAME);
    let target = target()?;
    let _ = std::fs::remove_file(&file);
    #[cfg(target_os = "linux")]
    std::os::unix::fs::symlink(&target, &file)?;
    #[cfg(not(target_os = "linux"))]
    {
        std::fs::write(&file, wrapper(&target))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755))?;
        }
    }
    #[cfg(windows)]
    if !in_path(&dir) {
        win_add_path(&dir)?;
    }
    Ok(status())
}

pub fn uninstall() -> crate::Result<Status> {
    let s = status();
    if !s.blocked {
        let _ = std::fs::remove_file(Path::new(&s.bin_dir).join(NAME));
    }
    Ok(status())
}

#[cfg(windows)]
fn powershell(script: &str) -> std::io::Result<String> {
    let out = std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .output()?;
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

fn win_user_path() -> Option<String> {
    #[cfg(windows)]
    return powershell("[Environment]::GetEnvironmentVariable('Path','User')").ok();
    #[cfg(not(windows))]
    None
}

/// SetEnvironmentVariable, not setx: setx truncates PATH at 1024 chars
#[cfg(windows)]
fn win_add_path(dir: &Path) -> std::io::Result<()> {
    let d = dir.display().to_string().replace('\'', "''");
    powershell(&format!(
        "$p=[Environment]::GetEnvironmentVariable('Path','User'); if(-not $p){{$p=''}}; \
         [Environment]::SetEnvironmentVariable('Path', ($p.TrimEnd(';') + ';{d}').TrimStart(';'), 'User')"
    ))
    .map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wrapper_is_ours() {
        let dir = std::env::temp_dir().join(format!("terminull-cmd-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("w");
        std::fs::write(&f, wrapper(Path::new("/opt/My App/bin"))).unwrap();
        assert_eq!(ours(&f).as_deref(), Some("/opt/My App/bin"));
        std::fs::write(&f, "#!/bin/sh\necho someone else\n").unwrap();
        assert_eq!(ours(&f), None);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
