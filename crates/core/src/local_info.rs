//! This machine's os / hostname / kernel / arch / shell, for the terminal info
//! panel of a local tab (electerm terminal-info/local-info-resolver.js).

use serde::Serialize;
use std::process::Command;

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LocalInfo {
    pub os: String,
    pub hostname: String,
    pub kernel: String,
    pub arch: String,
    pub shell: String,
    pub shell_version: String,
}

/// first line of a command's stdout, "" when it can't run
fn first_line(cmd: &str, args: &[&str]) -> String {
    Command::new(cmd)
        .args(args)
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .and_then(|s| s.lines().next().map(|l| l.trim().to_string()))
        .unwrap_or_default()
}

/// `shell` is the configured shell path (empty: the default one).
pub fn get(shell: &str) -> LocalInfo {
    let shell = if shell.is_empty() { crate::session::local::default_shell() } else { shell.to_string() };
    let name = shell.rsplit(['/', '\\']).next().unwrap_or_default().to_string();
    let arch = std::env::consts::ARCH.to_string();
    if cfg!(windows) {
        let ver = first_line("cmd", &["/c", "ver"]);
        let release = ver.split_whitespace().last().unwrap_or_default().trim_end_matches(']').to_string();
        let build = release.split('.').nth(2).and_then(|b| b.parse::<u32>().ok()).unwrap_or(0);
        let os = if build >= 22000 { "Windows 11" } else { "Windows 10" };
        return LocalInfo {
            os: format!("{os} ({release})"),
            hostname: std::env::var("COMPUTERNAME").unwrap_or_default(),
            kernel: format!("Windows NT {release}"),
            arch,
            shell_version: first_line(&shell, &["-NoProfile", "-Command", "$PSVersionTable.PSVersion.ToString()"]),
            shell: name,
        };
    }
    let release = first_line("uname", &["-r"]);
    let os = if cfg!(target_os = "macos") {
        format!("macOS {}", first_line("sw_vers", &["-productVersion"])).trim().to_string()
    } else {
        format!("Linux {release}").trim().to_string()
    };
    LocalInfo {
        os,
        hostname: first_line("uname", &["-n"]),
        kernel: release,
        arch,
        shell_version: first_line(&shell, &["--version"]),
        shell: name,
    }
}
