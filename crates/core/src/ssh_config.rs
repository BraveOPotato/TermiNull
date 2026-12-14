//! Read `~/.ssh/config` host entries so they can become bookmarks
//! (electerm's "load ssh config"). Only literal `Host` names are taken;
//! wildcard patterns are defaults, not hosts.

use serde::Serialize;

#[derive(Serialize, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SshConfigHost {
    pub title: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    /// IdentityFile, `~` expanded
    pub identity_file: String,
    /// ProxyJump as given (`user@host:port,...`)
    pub proxy_jump: String,
}

pub fn parse(text: &str, home: &str) -> Vec<SshConfigHost> {
    let mut out: Vec<SshConfigHost> = vec![];
    let mut current: Vec<usize> = vec![]; // indexes the active Host line applies to
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let (key, val) = match line.split_once(|c: char| c.is_whitespace() || c == '=') {
            Some((k, v)) => (k.to_ascii_lowercase(), v.trim_start_matches(|c: char| c.is_whitespace() || c == '=').trim().trim_matches('"')),
            None => continue,
        };
        match key.as_str() {
            "host" => {
                current.clear();
                for name in val.split_whitespace().filter(|n| !n.contains(['*', '?', '!'])) {
                    current.push(out.len());
                    out.push(SshConfigHost { title: name.into(), host: name.into(), port: 22, ..Default::default() });
                }
            }
            "match" => current.clear(),
            _ => {
                for &i in &current {
                    let h = &mut out[i];
                    match key.as_str() {
                        "hostname" => h.host = val.into(),
                        "port" => h.port = val.parse().unwrap_or(22),
                        "user" => h.username = val.into(),
                        "identityfile" if h.identity_file.is_empty() => {
                            h.identity_file = val.strip_prefix("~").map(|r| format!("{home}{r}")).unwrap_or_else(|| val.into())
                        }
                        "proxyjump" => h.proxy_jump = val.into(),
                        _ => {}
                    }
                }
            }
        }
    }
    out
}

pub fn load() -> Vec<SshConfigHost> {
    let home = dirs::home_dir().unwrap_or_default();
    let text = std::fs::read_to_string(home.join(".ssh").join("config")).unwrap_or_default();
    parse(&text, &home.to_string_lossy())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_hosts() {
        let cfg = "
Host *
  User nobody
Host web prod-web
  HostName 10.0.0.5
  Port=2200
  User deploy
  IdentityFile ~/.ssh/id_web
  IdentityFile ~/.ssh/other
# comment
Host jump
    HostName \"jump.example.com\"
    ProxyJump admin@bastion:22
Match host x
  User ignored
";
        let hosts = parse(cfg, "/home/me");
        assert_eq!(hosts.len(), 3);
        assert_eq!(hosts[0], SshConfigHost {
            title: "web".into(),
            host: "10.0.0.5".into(),
            port: 2200,
            username: "deploy".into(),
            identity_file: "/home/me/.ssh/id_web".into(),
            proxy_jump: "".into(),
        });
        assert_eq!(hosts[1].title, "prod-web");
        assert_eq!(hosts[1].port, 2200);
        assert_eq!(hosts[2].host, "jump.example.com");
        assert_eq!(hosts[2].proxy_jump, "admin@bastion:22");
        assert_eq!(hosts[2].username, "");
    }
}
