//! SSH/SFTP integration tests against a real sshd. Skipped unless
//! `TERMINULL_TEST_SSH_DIR` points at a dir with `clientkey`, `clientkey_rsa`
//! (passphrase "secret") and an sshd listening on 127.0.0.1:2222 that
//! accepts both. HOME is redirected there so known_hosts writes stay out of
//! the real ~/.ssh.

use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, Once};
use std::time::Duration;

use terminull_core::fs::Fs;
use terminull_core::session::{Output, Prompter, SessionOptions, Sessions};
use terminull_core::ssh::{self, HopOptions, SshOptions, Tunnel};
use terminull_core::transfer;

/// Says yes to every confirm (host keys).
fn yes() -> Prompter {
    Arc::new(|_| Box::pin(async { vec!["trust".to_string()] }))
}

fn dir() -> Option<String> {
    let d = std::env::var("TERMINULL_TEST_SSH_DIR").ok()?;
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        let home = format!("{d}/home");
        std::fs::create_dir_all(format!("{home}/.ssh")).unwrap();
        let _ = std::fs::remove_file(format!("{home}/.ssh/known_hosts"));
        // SAFETY: set once before any test thread reads HOME.
        unsafe { std::env::set_var("HOME", home) };
    });
    Some(d)
}

fn opts(d: &str) -> SshOptions {
    SshOptions {
        target: HopOptions {
            host: "127.0.0.1".into(),
            port: 2222,
            username: std::env::var("USER").unwrap(),
            private_key: std::fs::read_to_string(format!("{d}/clientkey")).unwrap(),
            ..Default::default()
        },
        cols: 80,
        rows: 24,
        ready_timeout: 10_000,
        ..Default::default()
    }
}

async fn wait_for(buf: &Arc<Mutex<Vec<u8>>>, needle: &str) -> bool {
    for _ in 0..100 {
        if String::from_utf8_lossy(&buf.lock().unwrap()).contains(needle) {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    false
}

#[tokio::test(flavor = "multi_thread")]
async fn shell_roundtrip() {
    let Some(d) = dir() else { return };
    let sessions = Sessions::default();
    let buf = Arc::new(Mutex::new(vec![]));
    let closed = Arc::new(Mutex::new(None));
    let (b, c) = (buf.clone(), closed.clone());
    let sink = Arc::new(move |o: Output| match o {
        Output::Data(x) => b.lock().unwrap().extend(x),
        Output::Closed(r) => *c.lock().unwrap() = Some(r),
        Output::Transfer(_) => {}
    });
    sessions.start("t1".into(), SessionOptions::Ssh(Box::new(opts(&d))), Default::default(), sink, yes()).await.unwrap();
    sessions.resize("t1", 100, 30).unwrap();
    // Shells like fish query the terminal (DA1, cursor position) and wait for
    // replies; answer them like xterm.js would.
    let sessions = Arc::new(sessions);
    let (b2, s2) = (buf.clone(), sessions.clone());
    let responder = tokio::spawn(async move {
        let mut answered = 0;
        loop {
            let text = String::from_utf8_lossy(&b2.lock().unwrap()).into_owned();
            let queries = text.matches("\x1b[0c").count() + text.matches("\x1b[6n").count();
            for _ in answered..queries {
                let _ = s2.write_raw("t1", b"\x1b[?62;22c\x1b[1;1R".to_vec());
            }
            answered = queries;
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
    });
    tokio::time::sleep(Duration::from_millis(1500)).await;
    // valid in bash, zsh and fish
    sessions.write("t1", "echo hi-4''2; tput cols\r").unwrap();
    assert!(wait_for(&buf, "hi-42").await, "{}", String::from_utf8_lossy(&buf.lock().unwrap()));
    assert!(wait_for(&buf, "100").await);
    sessions.write("t1", "exit\r").unwrap();
    for _ in 0..100 {
        if closed.lock().unwrap().is_some() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    responder.abort();
    assert_eq!(*closed.lock().unwrap(), Some(None));
}

#[tokio::test(flavor = "multi_thread")]
async fn encrypted_rsa_key_and_jump_host() {
    let Some(d) = dir() else { return };
    let mut o = opts(&d);
    o.target.private_key = std::fs::read_to_string(format!("{d}/clientkey_rsa")).unwrap();
    o.target.passphrase = "secret".into();
    // hop through the same server
    o.connection_hoppings = vec![opts(&d).target];
    let conn = ssh::connect(&o, None).await.unwrap();
    let out = conn.exec("echo jumped", std::time::Duration::from_secs(10)).await.unwrap().stdout;
    assert_eq!(out.trim(), "jumped");

    o.target.passphrase = "wrong".into();
    o.connection_hoppings.clear();
    assert!(ssh::connect(&o, None).await.is_err());
}

#[tokio::test(flavor = "multi_thread")]
async fn sftp_ops_and_transfer() {
    let Some(d) = dir() else { return };
    let conn = ssh::connect(&opts(&d), None).await.unwrap();
    let fs = Fs::Sftp(Arc::new(conn.sftp().await.unwrap()));
    let base = format!("{d}/remote-{}", std::process::id());
    fs.mkdir(&base).await.unwrap();
    fs.write_file(&format!("{base}/a.txt"), b"hello").await.unwrap();
    assert_eq!(fs.read_file(&format!("{base}/a.txt")).await.unwrap(), b"hello");
    fs.rename(&format!("{base}/a.txt"), &format!("{base}/b.txt")).await.unwrap();
    fs.chmod(&format!("{base}/b.txt"), 0o600).await.unwrap();
    let list = fs.list(&base).await.unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].name, "b.txt");
    assert_eq!(list[0].mode & 0o777, 0o600);

    // upload a local tree, download it back
    let local = format!("{d}/local-{}", std::process::id());
    std::fs::create_dir_all(format!("{local}/sub")).unwrap();
    std::fs::write(format!("{local}/sub/big.bin"), vec![9u8; 1_000_000]).unwrap();
    let no = AtomicBool::new(false);
    transfer::copy(&Fs::Local, &local, &fs, &format!("{base}/up"), &no, |_, _| {}).await.unwrap();
    transfer::copy(&fs, &format!("{base}/up"), &Fs::Local, &format!("{local}-back"), &no, |_, _| {}).await.unwrap();
    assert_eq!(std::fs::read(format!("{local}-back/sub/big.bin")).unwrap().len(), 1_000_000);

    fs.remove(&base).await.unwrap();
    assert!(!fs.exists(&base).await);
    std::fs::remove_dir_all(&local).unwrap();
    std::fs::remove_dir_all(format!("{local}-back")).unwrap();
}

async fn banner(mut s: impl tokio::io::AsyncRead + Unpin) -> [u8; 7] {
    let mut b = [0u8; 7];
    tokio::io::AsyncReadExt::read_exact(&mut s, &mut b).await.unwrap();
    b
}

/// Every forward kind ends up at sshd itself (127.0.0.1:2222), so reading its
/// banner proves the path works. Then ssh through the -D socks proxy and
/// through a ProxyCommand.
#[tokio::test(flavor = "multi_thread")]
async fn port_forwards_and_proxies() {
    let Some(d) = dir() else { return };
    let t = |kind: &str, lp, rp| Tunnel {
        ssh_tunnel: kind.into(),
        ssh_tunnel_local_port: lp,
        ssh_tunnel_remote_port: rp,
        ..Default::default()
    };
    let mut o = opts(&d);
    o.ssh_tunnels = vec![
        t("forwardLocalToRemote", 22299, 2222),
        t("dynamicForward", 22298, 0),
        t("forwardRemoteToLocal", 2222, 22297),
        t("remoteDynamicForward", 0, 22296),
    ];
    let sessions = Sessions::default();
    sessions.start("fw".into(), SessionOptions::Ssh(Box::new(o)), Default::default(), Arc::new(|_| {}), yes()).await.unwrap();
    let tcp = |p: u16| tokio::net::TcpStream::connect(("127.0.0.1", p));
    assert_eq!(&banner(tcp(22299).await.unwrap()).await, b"SSH-2.0", "-L");
    let socks = terminull_core::proxy::dial("socks5://127.0.0.1:22298", "127.0.0.1", 2222).await.unwrap();
    assert_eq!(&banner(socks).await, b"SSH-2.0", "-D");
    assert_eq!(&banner(tcp(22297).await.unwrap()).await, b"SSH-2.0", "-R");
    let socks = terminull_core::proxy::dial("socks4://127.0.0.1:22296", "127.0.0.1", 2222).await.unwrap();
    assert_eq!(&banner(socks).await, b"SSH-2.0", "remote -D");

    let mut o = opts(&d);
    o.proxy = "socks5://127.0.0.1:22298".into();
    let conn = ssh::connect(&o, None).await.unwrap();
    assert_eq!(conn.exec("echo via-proxy", std::time::Duration::from_secs(10)).await.unwrap().stdout, "via-proxy\n");

    let mut o = opts(&d);
    o.proxy_command = "nc %h %p".into();
    let conn = ssh::connect(&o, None).await.unwrap();
    assert_eq!(conn.exec("echo via-cmd", std::time::Duration::from_secs(10)).await.unwrap().stdout, "via-cmd\n");
    drop(conn);
    sessions.close("fw");
    // listeners close with the connection, freeing the ports
    for _ in 0..50 {
        if tcp(22299).await.is_err() && tcp(22298).await.is_err() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("tunnel listeners outlived the session");
}

/// The toolbar's tunnel control: add, stop (port freed), start again, remove.
#[tokio::test(flavor = "multi_thread")]
async fn live_tunnel_control() {
    let Some(d) = dir() else { return };
    let conn = ssh::connect(&opts(&d), Some(yes())).await.unwrap();
    let tcp = |p: u16| tokio::net::TcpStream::connect(("127.0.0.1", p));
    let t = |kind: &str, lp, rp| Tunnel { ssh_tunnel: kind.into(), ssh_tunnel_local_port: lp, ssh_tunnel_remote_port: rp, ..Default::default() };

    conn.add_tunnel(t("forwardLocalToRemote", 22289, 2222)).await.unwrap();
    conn.add_tunnel(t("forwardRemoteToLocal", 2222, 22287)).await.unwrap();
    // a busy port stays listed with its error
    assert!(conn.add_tunnel(t("forwardLocalToRemote", 22289, 2222)).await.is_err());
    let list = conn.tunnels();
    assert_eq!(list.iter().map(|x| x.status).collect::<Vec<_>>(), ["running", "running", "error"]);
    assert!(list[2].error.is_some());
    assert_eq!(&banner(tcp(22289).await.unwrap()).await, b"SSH-2.0");
    assert_eq!(&banner(tcp(22287).await.unwrap()).await, b"SSH-2.0");

    let (l, r) = (list[0].id.clone(), list[1].id.clone());
    conn.tunnel_command("stop", &l).await.unwrap();
    conn.tunnel_command("stop", &r).await.unwrap();
    assert_eq!(conn.tunnels()[0].status, "stopped");
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(tcp(22289).await.is_err(), "-L listener closed");
    assert!(tcp(22287).await.is_err(), "-R listener cancelled");

    conn.tunnel_command("start", &l).await.unwrap();
    assert_eq!(&banner(tcp(22289).await.unwrap()).await, b"SSH-2.0");
    conn.tunnel_command("remove", &l).await.unwrap();
    assert_eq!(conn.tunnels().len(), 2);
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(tcp(22289).await.is_err(), "removed tunnel stopped");
}

/// Starts a session whose sink and prompter are only weakly held here, ends
/// it with `end`, then reports whether both were freed (the app's sink owns
/// the webview channel, and through it the tab's whole xterm).
async fn freed_after(id: &str, opts: SessionOptions, end: impl FnOnce(&Sessions)) -> (bool, bool) {
    let sessions = Sessions::default();
    let sink: terminull_core::session::Sink = Arc::new(|_| {});
    let prompter = yes();
    let (ws, wp) = (Arc::downgrade(&sink), Arc::downgrade(&prompter));
    sessions
        .start(id.into(), opts, Default::default(), sink, prompter)
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_millis(800)).await;
    end(&sessions);
    for _ in 0..60 {
        if ws.strong_count() == 0 && wp.strong_count() == 0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    (ws.strong_count() == 0, wp.strong_count() == 0)
}

/// A closed tab must free its session (its xterm stays reachable through the
/// sink otherwise). "exit" then close is the app's order when the shell ends.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn closed_sessions_free_their_sink() {
    let local = || {
        SessionOptions::Local(terminull_core::session::local::LocalOptions {
            exec: "/bin/sh".into(),
            cols: 80,
            rows: 24,
            ..Default::default()
        })
    };
    assert_eq!(
        (true, true),
        freed_after("l1", local(), |s| s.close("l1")).await
    );
    assert_eq!(
        (true, true),
        freed_after("l2", local(), |s| {
            s.write("l2", "exit\r").unwrap();
            std::thread::sleep(Duration::from_millis(500));
            s.close("l2")
        })
        .await
    );
    let Some(d) = dir() else { return };
    let ssh = || SessionOptions::Ssh(Box::new(opts(&d)));
    assert_eq!(
        (true, true),
        freed_after("s1", ssh(), |s| s.close("s1")).await
    );
    assert_eq!(
        (true, true),
        freed_after("s2", ssh(), |s| {
            s.write("s2", "exit\r").unwrap();
            std::thread::sleep(Duration::from_millis(500));
            s.close("s2")
        })
        .await
    );
}
