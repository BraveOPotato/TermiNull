//! Global show/hide hotkey (electerm app/lib/shortcut.js): pressed while the
//! window has focus it minimizes, otherwise it brings the window back.
use std::sync::Mutex;
use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

/// Same as `hotkey` in src/common/default-setting.ts, for configs that never saved one.
pub const DEFAULT: &str = "Control+2";

static CURRENT: Mutex<String> = Mutex::new(String::new());

/// Swap the registered accelerator ('' turns it off). False when the new one
/// can't be registered; the old one then stays.
pub fn set(app: &AppHandle, hotkey: &str) -> bool {
    let mut cur = CURRENT.lock().unwrap();
    if *cur == hotkey {
        return true;
    }
    let gs = app.global_shortcut();
    if !hotkey.is_empty() {
        let res = gs.on_shortcut(hotkey, |app, _, ev| {
            if ev.state == ShortcutState::Pressed {
                toggle(app)
            }
        });
        if let Err(e) = res {
            log::warn!("hotkey {hotkey}: {e}");
            return false;
        }
    }
    if !cur.is_empty() {
        let _ = gs.unregister(cur.as_str());
    }
    *cur = hotkey.to_string();
    true
}

fn toggle(app: &AppHandle) {
    let Some(w) = app.get_webview_window("main") else { return };
    if w.is_focused().unwrap_or(false) {
        let _ = w.minimize();
    } else {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}
