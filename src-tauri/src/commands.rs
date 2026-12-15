//! IPC surface. Every command is a thin adapter over `electerm_core`; no logic
//! lives here beyond argument plumbing. Grouped by domain, mirrored 1:1 by
//! `src/api/*.ts` on the frontend.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use electerm_core::db::Db;
use electerm_core::fs::{FileEntry, Fs};
use electerm_core::session::codec::CodecOptions;
use electerm_core::session::transfer::{TransferEvent, TransferReply};
use electerm_core::session::{Output, Prompt, Prompter, SessionOptions, Sessions, serial};
use electerm_core::{Error, Result, transfer};
use serde::Serialize;
use serde_json::{Map, Value};
use tauri::State;
use tauri::ipc::{Channel, InvokeResponseBody};

pub struct AppState {
    pub db: Db,
    pub sessions: Sessions,
    /// sftp sessions keyed by terminal session id
    pub sftps: Mutex<HashMap<String, Fs>>,
    pub transfers: Mutex<HashMap<String, Arc<AtomicBool>>>,
    /// Questions waiting for the user, keyed by prompt id.
    pub prompts: Arc<Mutex<HashMap<String, tokio::sync::oneshot::Sender<Vec<String>>>>>,
    pub login: electerm_core::secure::LoginPassword,
    /// false while a login password is set and not entered yet
    pub unlocked: AtomicBool,
}

impl AppState {
    /// data, sessions and files stay closed until the login password is entered
    fn check(&self) -> Result<()> {
        if self.unlocked.load(Ordering::SeqCst) { Ok(()) } else { Err(Error::msg("locked")) }
    }

    fn db(&self) -> Result<&Db> {
        self.check()?;
        Ok(&self.db)
    }
}

type St<'a> = State<'a, AppState>;

// ---------- login password ----------

#[derive(Serialize)]
pub struct AuthState {
    required: bool,
    unlocked: bool,
}

#[tauri::command]
pub fn auth_state(st: St) -> AuthState {
    AuthState { required: st.login.required(), unlocked: st.unlocked.load(Ordering::SeqCst) }
}

/// true and unlocked when the password matches
#[tauri::command(async)]
pub fn auth_unlock(st: St, password: String) -> bool {
    let ok = st.login.check(&password);
    if ok {
        st.unlocked.store(true, Ordering::SeqCst);
    } else {
        // slows down guessing through the IPC
        std::thread::sleep(std::time::Duration::from_millis(500));
    }
    ok
}

/// set or ('' ) remove the login password; only while unlocked
#[tauri::command(async)]
pub fn auth_set_password(st: St, password: String) -> Result<()> {
    st.check()?;
    st.login.set(&password)
}

// ---------- app ----------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    platform: &'static str,
    home: String,
    default_shell: String,
    version: &'static str,
    data_dir: String,
    /// launch arguments, without the program name
    argv: Vec<String>,
    repository: &'static str,
}

/// Font families installed on this machine.
#[tauri::command]
pub async fn font_families() -> Vec<String> {
    tauri::async_runtime::spawn_blocking(electerm_core::fonts::families).await.unwrap_or_default()
}

/// Re-register the global hotkey; false keeps the old one (bad or taken accelerator).
#[tauri::command]
pub fn set_hotkey(app: tauri::AppHandle, hotkey: String) -> bool {
    crate::hotkey::set(&app, &hotkey)
}

#[tauri::command]
pub fn set_debug(on: bool) {
    log::set_max_level(if on { log::LevelFilter::Debug } else { log::LevelFilter::Warn });
}

#[tauri::command]
pub fn app_info(app: tauri::AppHandle) -> AppInfo {
    use tauri::Manager;
    AppInfo {
        platform: std::env::consts::OS,
        home: std::env::home_dir().unwrap_or_default().to_string_lossy().into_owned(),
        default_shell: electerm_core::session::local::default_shell(),
        version: env!("CARGO_PKG_VERSION"),
        data_dir: app.path().app_config_dir().unwrap_or_default().to_string_lossy().into_owned(),
        argv: std::env::args().skip(1).collect(),
        repository: env!("CARGO_PKG_REPOSITORY"),
    }
}

/// `electerm` on PATH: action is status | install | uninstall
#[tauri::command(async)]
pub fn install_command(action: String) -> Result<electerm_core::install_command::Status> {
    use electerm_core::install_command as ic;
    Ok(match action.as_str() {
        "install" => ic::install()?,
        "uninstall" => ic::uninstall()?,
        _ => ic::status(),
    })
}

/// new ssh key pair (rsa generation takes a moment, so off the main thread)
#[tauri::command(async)]
pub fn generate_ssh_key(options: electerm_core::keygen::KeygenOptions) -> Result<electerm_core::keygen::Generated> {
    electerm_core::keygen::generate(options)
}

// ---------- settings sync ----------

#[tauri::command]
pub async fn sync_test(st: St<'_>, req: electerm_core::sync::Request) -> Result<()> {
    st.check()?;
    electerm_core::sync::test(&req).await
}

#[tauri::command]
pub async fn sync_download(st: St<'_>, req: electerm_core::sync::Request, names: Vec<String>) -> Result<electerm_core::sync::Remote> {
    st.check()?;
    electerm_core::sync::download(&req, &names).await
}

#[tauri::command]
pub async fn sync_upload(st: St<'_>, req: electerm_core::sync::Request, files: std::collections::BTreeMap<String, String>) -> Result<()> {
    st.check()?;
    electerm_core::sync::upload(&req, &files).await
}

/// scrypt is deliberately slow: off the main thread
#[tauri::command(async)]
pub fn sync_encrypt(text: String, pass: String) -> String {
    electerm_core::sync::encrypt(&text, &pass)
}

#[tauri::command(async)]
pub fn sync_decrypt(text: String, pass: String) -> Result<String> {
    electerm_core::sync::decrypt(&text, &pass)
}

/// size of a local folder, recursively
#[tauri::command(async)]
pub fn local_dir_size(path: String) -> u64 {
    electerm_core::fs::local_dir_size(std::path::Path::new(&path))
}

pub const DEEP_LINK_SCHEMES: [&str; 8] = ["ssh", "telnet", "vnc", "rdp", "spice", "serial", "ftp", "electerm"];

/// url scheme handlers: action is status | register | unregister; returns scheme -> registered
#[tauri::command(async)]
pub fn deep_link(app: tauri::AppHandle, action: String) -> std::result::Result<std::collections::BTreeMap<&'static str, bool>, String> {
    use tauri_plugin_deep_link::DeepLinkExt;
    let dl = app.deep_link();
    for s in DEEP_LINK_SCHEMES {
        match action.as_str() {
            "register" => dl.register(s),
            "unregister" => dl.unregister(s),
            _ => Ok(()),
        }
        .map_err(|e| e.to_string())?;
    }
    Ok(DEEP_LINK_SCHEMES.iter().map(|s| (*s, dl.is_registered(s).unwrap_or(false))).collect())
}

/// os / hostname / kernel / arch / shell of this machine
#[tauri::command]
pub async fn local_info(shell: String) -> electerm_core::local_info::LocalInfo {
    tauri::async_runtime::spawn_blocking(move || electerm_core::local_info::get(&shell)).await.unwrap_or_default()
}

// ---------- db ----------

#[tauri::command]
pub fn db_find(st: St, collection: String) -> Result<Vec<Value>> {
    st.db()?.find(&collection)
}

#[tauri::command]
pub fn db_upsert(st: St, collection: String, docs: Vec<Value>) -> Result<()> {
    st.db()?.upsert(&collection, docs)
}

#[tauri::command]
pub fn db_update(st: St, collection: String, id: String, patch: Map<String, Value>) -> Result<()> {
    st.db()?.update(&collection, &id, patch)
}

#[tauri::command]
pub fn db_remove(st: St, collection: String, ids: Vec<String>) -> Result<()> {
    st.db()?.remove(&collection, &ids)
}

#[tauri::command]
pub fn db_replace(st: St, collection: String, docs: Vec<Value>) -> Result<()> {
    st.db()?.replace_all(&collection, docs)
}

#[tauri::command]
pub fn config_get(st: St) -> Result<Map<String, Value>> {
    st.db()?.get_config()
}

#[tauri::command]
pub fn config_save(st: St, patch: Map<String, Value>) -> Result<Map<String, Value>> {
    st.db()?.save_config(patch)
}

// ---------- sessions ----------

#[derive(Serialize, Clone)]
pub struct PromptEvent {
    id: String,
    options: Prompt,
}

/// `on_data` gets raw terminal bytes (ArrayBuffer in JS), `on_close` gets
/// `null` or an error string once, `on_prompt` asks the user something
/// (answer with `session_prompt_reply`).
#[tauri::command]
#[allow(clippy::too_many_arguments)] // a Tauri command takes its arguments flat
pub async fn session_start(
    st: St<'_>,
    id: String,
    opts: SessionOptions,
    codec: CodecOptions,
    on_data: Channel<InvokeResponseBody>,
    on_close: Channel<Option<String>>,
    on_prompt: Channel<PromptEvent>,
    on_transfer: Channel<TransferEvent>,
) -> Result<()> {
    st.check()?;
    let pending = st.prompts.clone();
    let prompter: Prompter = Arc::new(move |options| {
        let (tx, rx) = tokio::sync::oneshot::channel();
        let id = uuid();
        pending.lock().unwrap().insert(id.clone(), tx);
        let _ = on_prompt.send(PromptEvent { id, options });
        Box::pin(async move { rx.await.unwrap_or_default() })
    });
    // Every channel message is a webview eval (plus a fetch over 1 KiB) on
    // the UI thread, so a flood of small pty reads would starve rendering:
    // one thread per session merges output on the way (see `pump`).
    let (tx, rx) = std::sync::mpsc::channel::<Output>();
    std::thread::spawn(move || {
        pump(
            rx,
            |buf| on_data.send(InvokeResponseBody::Raw(buf)).is_ok(),
            |out| match out {
                Output::Closed(reason) => {
                    let _ = on_close.send(reason);
                }
                Output::Transfer(e) => {
                    let _ = on_transfer.send(e);
                }
                Output::Data(_) => {}
            },
            std::time::Duration::from_millis(4),
        )
    });
    let sink = Arc::new(move |out: Output| {
        let _ = tx.send(out);
    });
    st.sessions.start(id, opts, codec, sink, prompter).await
}

/// Forwards session output in order, merging data chunks that queued up. The
/// first chunk after a quiet spell goes out at once (typing echo stays
/// instant); while output keeps coming, at most one data message per `gap`.
/// Stops when `data` reports the receiver gone or every sender is dropped.
fn pump(rx: std::sync::mpsc::Receiver<Output>, mut data: impl FnMut(Vec<u8>) -> bool, mut other: impl FnMut(Output), gap: std::time::Duration) {
    const MAX: usize = 4 << 20;
    let mut next = rx.recv().ok();
    while let Some(out) = next.take() {
        if let Output::Data(mut buf) = out {
            while buf.len() < MAX {
                match rx.try_recv() {
                    Ok(Output::Data(d)) => buf.extend_from_slice(&d),
                    Ok(o) => {
                        next = Some(o);
                        break;
                    }
                    Err(_) => break,
                }
            }
            if !data(buf) {
                return;
            }
            std::thread::sleep(gap);
        } else {
            other(out);
        }
        if next.is_none() {
            next = rx.recv().ok();
        }
    }
}

#[tauri::command]
pub fn session_transfer(st: St, id: String, reply: TransferReply) -> Result<()> {
    st.sessions.transfer_reply(&id, reply)
}

/// Empty `results` = cancelled.
#[tauri::command]
pub fn session_prompt_reply(st: St, id: String, results: Vec<String>) {
    if let Some(tx) = st.prompts.lock().unwrap().remove(&id) {
        let _ = tx.send(results);
    }
}

fn uuid() -> String {
    use std::sync::atomic::AtomicU64;
    static N: AtomicU64 = AtomicU64::new(0);
    format!("p{}", N.fetch_add(1, Ordering::Relaxed))
}

#[tauri::command]
pub fn session_write(st: St, id: String, data: String) -> Result<()> {
    st.sessions.write(&id, &data)
}

/// For xterm's onBinary (latin1 byte strings).
#[tauri::command]
pub fn session_write_binary(st: St, id: String, data: Vec<u8>) -> Result<()> {
    st.sessions.write_raw(&id, data)
}

/// Serial toolbar: DTR / RTS / break, modem lines, rx view (off the main thread: a break blocks 250ms).
#[tauri::command(async)]
pub fn session_serial(st: St, id: String, cmd: electerm_core::session::serial::SerialCmd) -> Result<electerm_core::session::serial::SerialState> {
    st.sessions.serial(&id, cmd)
}

#[tauri::command]
pub fn session_resize(st: St, id: String, cols: u16, rows: u16) -> Result<()> {
    st.sessions.resize(&id, cols, rows)
}

#[tauri::command]
pub fn session_set_encoding(st: St, id: String, encode: String) -> Result<()> {
    st.sessions.set_encoding(&id, &encode)
}

#[tauri::command]
pub fn session_close(st: St, id: String) {
    st.sessions.close(&id);
    st.sftps.lock().unwrap().remove(&id);
}

#[tauri::command(async)]
pub fn serial_list() -> Vec<serial::PortInfo> {
    serial::list_ports()
}

#[tauri::command]
pub fn ssh_algorithms() -> electerm_core::ssh::Algorithms {
    electerm_core::ssh::algorithms()
}

#[tauri::command(async)]
pub fn ssh_config_hosts() -> Vec<electerm_core::ssh_config::SshConfigHost> {
    electerm_core::ssh_config::load()
}

// ---------- file system ----------

/// "local" or the id of an ssh session with an open sftp channel.
fn fs(st: &AppState, fs_id: &str) -> Result<Fs> {
    st.check()?;
    if fs_id == "local" {
        return Ok(Fs::Local);
    }
    st.sftps.lock().unwrap().get(fs_id).cloned().ok_or_else(|| Error::msg("sftp not connected"))
}

/// Run a command on an ssh session's connection (separate exec channel); stdout.
#[tauri::command]
pub async fn ssh_exec(st: St<'_>, id: String, cmd: String, timeout_ms: Option<u64>) -> Result<electerm_core::ssh::ExecOutput> {
    st.check()?;
    let conn = st.sessions.ssh_conn(&id).ok_or_else(|| Error::msg("SSH session disconnected"))?;
    let timeout = std::time::Duration::from_millis(timeout_ms.unwrap_or(30_000));
    conn.exec(&cmd, timeout).await
}

/// The session toolbar's tunnel control: `list`, `add` (with `tunnel`), or
/// `start` / `stop` / `remove` (with `tunnel_id`). Returns the new list.
#[tauri::command]
pub async fn ssh_tunnel(
    st: St<'_>,
    id: String,
    command: String,
    tunnel_id: Option<String>,
    tunnel: Option<electerm_core::ssh::Tunnel>,
) -> Result<Vec<electerm_core::ssh::TunnelState>> {
    let conn = st.sessions.ssh_conn(&id).ok_or_else(|| Error::msg("SSH session disconnected"))?;
    match (command.as_str(), tunnel) {
        ("list", _) => {}
        // a failed start stays listed with its error
        ("add", Some(t)) => drop(conn.add_tunnel(t).await),
        (cmd, _) => conn.tunnel_command(cmd, tunnel_id.as_deref().unwrap_or_default()).await?,
    }
    Ok(conn.tunnels())
}

/// Open the sftp subsystem on an ssh session; returns the remote home dir.
/// an ftp tab's file system (no terminal); `id` is the tab id
#[tauri::command]
pub async fn ftp_open(st: St<'_>, id: String, options: electerm_core::ftp::FtpOptions) -> Result<String> {
    st.check()?;
    let f = Fs::Ftp(Arc::new(electerm_core::ftp::Ftp::open(options).await?));
    let home = f.home().await?;
    st.sftps.lock().unwrap().insert(id, f);
    Ok(home)
}

#[tauri::command]
pub async fn sftp_open(st: St<'_>, id: String) -> Result<String> {
    if let Ok(f) = fs(&st, &id) {
        return f.home().await;
    }
    let conn = st.sessions.ssh_conn(&id).ok_or_else(|| Error::msg("not an ssh session"))?;
    let f = Fs::Sftp(Arc::new(conn.sftp().await?));
    let home = f.home().await?;
    st.sftps.lock().unwrap().insert(id, f);
    Ok(home)
}

#[tauri::command]
pub async fn fs_home(st: St<'_>, fs_id: String) -> Result<String> {
    fs(&st, &fs_id)?.home().await
}

#[tauri::command]
pub async fn fs_list(st: St<'_>, fs_id: String, path: String) -> Result<Vec<FileEntry>> {
    fs(&st, &fs_id)?.list(&path).await
}

#[tauri::command]
pub async fn fs_stat(st: St<'_>, fs_id: String, path: String) -> Result<FileEntry> {
    fs(&st, &fs_id)?.stat(&path).await
}

#[tauri::command]
pub async fn fs_mkdir(st: St<'_>, fs_id: String, path: String) -> Result<()> {
    fs(&st, &fs_id)?.mkdir(&path).await
}

#[tauri::command]
pub async fn fs_touch(st: St<'_>, fs_id: String, path: String) -> Result<()> {
    fs(&st, &fs_id)?.touch(&path).await
}

#[tauri::command]
pub async fn fs_rename(st: St<'_>, fs_id: String, from: String, to: String) -> Result<()> {
    fs(&st, &fs_id)?.rename(&from, &to).await
}

#[tauri::command]
pub async fn fs_remove(st: St<'_>, fs_id: String, path: String) -> Result<()> {
    fs(&st, &fs_id)?.remove(&path).await
}

#[tauri::command]
pub async fn fs_chmod(st: St<'_>, fs_id: String, path: String, mode: u32) -> Result<()> {
    fs(&st, &fs_id)?.chmod(&path, mode).await
}

#[tauri::command]
pub async fn fs_read_text(st: St<'_>, fs_id: String, path: String) -> Result<String> {
    let bytes = fs(&st, &fs_id)?.read_file(&path).await?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// Raw bytes (arrives as an ArrayBuffer), e.g. a terminal background image.
#[tauri::command]
pub async fn fs_read_bytes(st: St<'_>, fs_id: String, path: String) -> Result<tauri::ipc::Response> {
    Ok(tauri::ipc::Response::new(fs(&st, &fs_id)?.read_file(&path).await?))
}

#[tauri::command]
pub async fn fs_write_text(st: St<'_>, fs_id: String, path: String, text: String) -> Result<()> {
    fs(&st, &fs_id)?.write_file(&path, text.as_bytes()).await
}

/// Append to a local text file, creating it and its folders (session logs).
#[tauri::command] // sync: appends must keep their order
pub fn log_append(path: String, text: String) -> Result<()> {
    use std::io::Write;
    let path = std::path::Path::new(&path);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(path)?;
    f.write_all(text.as_bytes())?;
    Ok(())
}

// ---------- transfers ----------

/// Resolves when the copy finishes. Progress: `[transferred, total]`.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn transfer_start(
    st: St<'_>,
    id: String,
    src_fs: String,
    from: String,
    dst_fs: String,
    to: String,
    on_progress: Channel<(u64, u64)>,
) -> Result<()> {
    let (src, dst) = (fs(&st, &src_fs)?, fs(&st, &dst_fs)?);
    let cancel = Arc::new(AtomicBool::new(false));
    st.transfers.lock().unwrap().insert(id.clone(), cancel.clone());
    let res = transfer::copy(&src, &from, &dst, &to, &cancel, |d, t| {
        let _ = on_progress.send((d, t));
    })
    .await;
    st.transfers.lock().unwrap().remove(&id);
    res
}

#[tauri::command]
pub fn transfer_cancel(st: St, id: String) {
    if let Some(c) = st.transfers.lock().unwrap().get(&id) {
        c.store(true, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pump_merges_data_and_keeps_order() {
        let (tx, rx) = std::sync::mpsc::channel();
        for o in [Output::Data(b"a".to_vec()), Output::Data(b"b".to_vec()), Output::Closed(None), Output::Data(b"c".to_vec())] {
            tx.send(o).unwrap();
        }
        drop(tx);
        let mut seen = vec![];
        let log = std::cell::RefCell::new(&mut seen);
        pump(
            rx,
            |d| {
                log.borrow_mut().push(String::from_utf8(d).unwrap());
                true
            },
            |o| log.borrow_mut().push(format!("{}", matches!(o, Output::Closed(None)))),
            std::time::Duration::ZERO,
        );
        assert_eq!(seen, ["ab", "true", "c"]);
    }
}
