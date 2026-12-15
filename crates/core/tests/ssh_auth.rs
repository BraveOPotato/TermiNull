//! Interactive auth against an in-process russh server (no sshd needed):
//! host key confirm, keyboard-interactive OTP, password asked when missing.

use std::borrow::Cow;
use std::sync::{Arc, Mutex};

use terminull_core::session::{Prompt, Prompter};
use terminull_core::ssh::{self, HopOptions, SshOptions};
use russh::server::{self, Auth, Response};

const HOST_KEY: &str = "-----BEGIN OPENSSH PRIVATE KEY-----
b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW
QyNTUxOQAAACCd6gF8f/QC64Mki9xtMXHdxhGgf/pKpTWGS/W0rpF3lgAAAIguLdQhLi3U
IQAAAAtzc2gtZWQyNTUxOQAAACCd6gF8f/QC64Mki9xtMXHdxhGgf/pKpTWGS/W0rpF3lg
AAAEDxr8eQK8yqsEUJj9Sn9zbQCIkZK77uB7sHuf4uKe4B953qAXx/9ALrgySL3G0xcd3G
EaB/+kqlNYZL9bSukXeWAAAABHRlc3QB
-----END OPENSSH PRIVATE KEY-----";

/// Accepts keyboard-interactive OTP "123456" or password "pw".
struct Server;

impl server::Handler for Server {
    type Error = russh::Error;

    async fn auth_password(&mut self, _: &str, pw: &str) -> Result<Auth, Self::Error> {
        Ok(if pw == "pw" { Auth::Accept } else { Auth::reject() })
    }

    async fn auth_keyboard_interactive<'a>(&'a mut self, _: &str, _: &str, r: Option<Response<'a>>) -> Result<Auth, Self::Error> {
        Ok(match r {
            None => Auth::Partial {
                name: "otp".into(),
                instructions: "".into(),
                prompts: Cow::Owned(vec![("Verification code: ".into(), false)]),
            },
            Some(mut r) => {
                if r.next().as_deref() == Some(&b"123456"[..]) { Auth::Accept } else { Auth::reject() }
            }
        })
    }
}

async fn serve() -> u16 {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let cfg = Arc::new(server::Config {
        keys: vec![russh::keys::PrivateKey::from_openssh(HOST_KEY).unwrap()],
        auth_rejection_time: std::time::Duration::ZERO,
        ..Default::default()
    });
    tokio::spawn(async move {
        while let Ok((sock, _)) = listener.accept().await {
            let cfg = cfg.clone();
            tokio::spawn(async move {
                if let Ok(s) = server::run_stream(cfg, sock, Server).await {
                    let _ = s.await;
                }
            });
        }
    });
    port
}

/// Records every prompt and answers from `answers` by substring.
fn prompter(log: Arc<Mutex<Vec<Prompt>>>, otp: &'static str) -> Prompter {
    Arc::new(move |p: Prompt| {
        log.lock().unwrap().push(p.clone());
        let a = if p.mode.is_some() {
            vec!["trust".into()]
        } else if p.prompts[0].prompt.contains("Verification") {
            vec![otp.into()]
        } else {
            vec!["pw".into()]
        };
        Box::pin(async move { a })
    })
}

fn opts(port: u16) -> SshOptions {
    SshOptions { target: HopOptions { host: "127.0.0.1".into(), port, username: "u".into(), ..Default::default() }, ready_timeout: 10_000, ..Default::default() }
}

fn isolate_home() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        let home = std::env::temp_dir().join(format!("terminull-auth-test-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        // SAFETY: set once before any connection reads HOME.
        unsafe { std::env::set_var("HOME", home) };
    });
}

#[tokio::test(flavor = "multi_thread")]
async fn otp_and_host_key_prompts() {
    isolate_home();
    let port = serve().await;
    let log = Arc::new(Mutex::new(vec![]));
    ssh::connect(&opts(port), Some(prompter(log.clone(), "123456"))).await.unwrap();
    let log = log.lock().unwrap();
    assert_eq!(log[0].mode, Some("confirm"), "host key confirm first");
    assert!(log[1].prompts[0].prompt.contains("Verification code"));
}

#[tokio::test(flavor = "multi_thread")]
async fn asks_password_when_otp_fails() {
    isolate_home();
    let port = serve().await;
    let log = Arc::new(Mutex::new(vec![]));
    ssh::connect(&opts(port), Some(prompter(log.clone(), "wrong"))).await.unwrap();
    assert!(log.lock().unwrap().iter().any(|p| p.name.starts_with("password for u@")));
}
