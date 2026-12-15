#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;
mod hotkey;

use commands::*;
use tauri::Manager;

fn main() {
    // RUST_LOG still wins; otherwise warnings, and debug once the debug setting is on
    env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("debug")).init();
    if std::env::var_os("RUST_LOG").is_none() {
        log::set_max_level(log::LevelFilter::Warn);
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .setup(|app| {
            migrate_old_dirs(app);
            let dir = app.path().app_config_dir()?;
            let key = terminull_core::secure::storage_key(&dir, true)?;
            let db = terminull_core::db::Db::open_with(&dir, Some(terminull_core::secure::Cipher::new(&key)))?;
            let login = terminull_core::secure::LoginPassword::new(&dir);
            let conf = db.get_config().unwrap_or_default();
            let flag = |k: &str| conf.get(k).and_then(|v| v.as_bool()).unwrap_or(false);
            // a second launch hands its argv (ssh targets, deep links) to this window and exits
            if !flag("allowMultiInstance") {
                app.handle().plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
                    open_argv(app, argv.into_iter().skip(1).collect());
                }))?;
            }
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                let h = app.handle().clone();
                // macOS delivers deep links as events; Linux / Windows pass them as argv
                app.deep_link().on_open_url(move |e| open_argv(&h, e.urls().iter().map(|u| u.to_string()).collect()));
            }
            main_window(app, &db, flag("disableDeveloperTool"))?;
            let saved = db.get_config().ok().and_then(|c| c.get("hotkey").and_then(|v| v.as_str()).map(String::from));
            hotkey::set(app.handle(), saved.as_deref().unwrap_or(hotkey::DEFAULT));
            app.manage(AppState {
                db,
                sessions: Default::default(),
                sftps: Default::default(),
                transfers: Default::default(),
                prompts: Default::default(),
                unlocked: (!login.required()).into(),
                login,
            });
            #[cfg(debug_assertions)]
            dev_eval(app);
            Ok(())
        })
        .invoke_handler(gate_while_locked(tauri::generate_handler![
            app_info,
            commands::set_debug,
            commands::local_info,
            commands::session_serial,
            commands::font_families,
            commands::set_hotkey,
            commands::install_command,
            commands::deep_link,
            commands::generate_ssh_key,
            commands::ftp_open,
            commands::sync_test,
            commands::sync_download,
            commands::sync_upload,
            commands::sync_encrypt,
            commands::sync_decrypt,
            commands::local_dir_size,
            commands::auth_state,
            commands::auth_unlock,
            commands::auth_set_password,
            db_find,
            db_upsert,
            db_update,
            db_remove,
            db_replace,
            config_get,
            config_save,
            session_start,
            session_write,
            session_write_binary,
            session_resize,
            session_set_encoding,
            session_transfer,
            session_close,
            session_prompt_reply,
            serial_list,
            ssh_config_hosts,
            ssh_algorithms,
            ssh_tunnel,
            ssh_exec,
            sftp_open,
            fs_home,
            fs_list,
            fs_stat,
            fs_mkdir,
            fs_touch,
            fs_rename,
            fs_remove,
            fs_chmod,
            fs_read_text,
            fs_read_bytes,
            fs_write_text,
            log_append,
            transfer_start,
            transfer_cancel,
        ]))
        .run(tauri::generate_context!())
        .expect("error while running TermiNull");
}

/// Commands the login screen needs; everything else waits for the login password.
const OPEN_WHILE_LOCKED: &[&str] = &["auth_state", "auth_unlock"];

/// The app lock, in one place: while a login password is set and not entered,
/// every app command but the login screen's is refused (plugin commands such
/// as the window controls don't pass through here).
fn gate_while_locked<R: tauri::Runtime>(
    handler: impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static,
) -> impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static {
    move |invoke| {
        let open = OPEN_WHILE_LOCKED.contains(&invoke.message.command());
        if !open && !invoke.message.webview().state::<AppState>().is_unlocked() {
            invoke.resolver.reject("locked");
            return true;
        }
        handler(invoke)
    }
}

/// Bring the window forward and let the UI turn argv into a tab (see command-line.ts).
fn open_argv(app: &tauri::AppHandle, argv: Vec<String>) {
    use tauri::Emitter;
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
    let _ = app.emit("open-argv", argv);
}

/// The window is see-through only when the saved opacity is below 1: a
/// transparent WebKitGTK window paints black on some Linux setups, so the
/// default window stays opaque and a new opacity takes effect on restart.
/// Data from before the TermiNull rename lives under the old identifier: move it
/// over once, unless the new folder already exists.
fn migrate_old_dirs(app: &tauri::App) {
    let p = app.path();
    for new in [p.app_config_dir(), p.app_data_dir(), p.app_local_data_dir(), p.app_cache_dir()].into_iter().flatten() {
        let old = new.with_file_name("org.electerm.rs");
        if !new.exists() && old.is_dir() && let Err(e) = std::fs::rename(&old, &new) {
            log::warn!("moving {} to {}: {e}", old.display(), new.display());
        }
    }
}

fn main_window(app: &tauri::App, db: &terminull_core::db::Db, no_devtools: bool) -> tauri::Result<()> {
    let conf = &app.config().app.windows[0];
    let builder = tauri::WebviewWindowBuilder::from_config(app.handle(), conf)?.devtools(!no_devtools);
    #[cfg(not(target_os = "macos"))]
    let builder = {
        let opacity = db.get_config().ok().and_then(|c| c.get("opacity").and_then(|v| v.as_f64())).unwrap_or(1.0);
        builder.transparent(opacity < 1.0)
    };
    #[cfg(target_os = "macos")]
    let _ = db;
    builder.build()?;
    Ok(())
}

/// Debug builds only: when `TERMINULL_DEV_EVAL=<file.js>` is set, run that file
/// in the webview whenever it changes. Used to script UI checks.
#[cfg(debug_assertions)]
fn dev_eval(app: &tauri::App) {
    let Ok(path) = std::env::var("TERMINULL_DEV_EVAL") else { return };
    let Some(w) = app.get_webview_window("main") else { return };
    std::thread::spawn(move || {
        let mut last = None;
        loop {
            let m = std::fs::metadata(&path).and_then(|m| m.modified()).ok();
            if m.is_some() && m != last {
                last = m;
                if let Ok(js) = std::fs::read_to_string(&path) {
                    let _ = w.eval(&js);
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
    });
}
