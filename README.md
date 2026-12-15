<img src="src/assets/terminull-tn-monogram.svg" alt="" width="96" height="96">

# TermiNull

TermiNull is a fork of [Electerm](https://github.com/electerm/electerm), a terminal and SSH, SFTP, Telnet, and serial client. It ports Electerm from Electron and Node.js to **Rust and Tauri 2**.

All I/O (PTYs, SSH, SFTP, telnet, serial, file transfer, storage) is Rust. The UI is React + antd + xterm.js, which is the same widget stack electerm uses, so it looks and behaves the same. Translations (16 languages) and the ~300 bundled terminal themes come from electerm's own `@electerm/electerm-locales` and `@electerm/electerm-themes` packages.

## Run

```sh
npm install
npx tauri dev          # dev, hot reload
npx tauri build        # release bundles (deb/rpm/AppImage/msi/dmg)
```

Linux needs the usual Tauri deps (webkit2gtk-4.1, libsoup-3, openssl, libudev).

## Test

```sh
cargo test -p terminull-core                             # unit tests (db, telnet, pty, transfer, ssh config)
npm test                                                  # frontend self-checks (src/**/*.test.ts)
npx tsc --noEmit                                          # frontend types
cargo clippy --workspace --all-targets
```

The SSH/SFTP integration tests (`crates/core/tests/ssh.rs`) run against a real sshd and skip themselves unless `TERMINULL_TEST_SSH_DIR` is set. Point it at a directory holding `clientkey` (ed25519), `clientkey_rsa` (passphrase `secret`) and an sshd on `127.0.0.1:2222` that accepts both. A throwaway non-root sshd with its own `HostKey`, `AuthorizedKeysFile` and `UsePAM no` is enough. The tests redirect `HOME` there, so `known_hosts` writes never touch your real `~/.ssh`.

## Architecture

```
crates/core/      terminull-core: all non-UI logic. No Tauri dependency, unit-testable.
  db.rs           JSON document store (electerm's nedb): one file per collection, atomic writes, 0600
  session/        terminal backends as actors: local.rs (pty), telnet.rs, serial.rs (+ ssh.rs)
  ssh.rs          connect/auth chain, known_hosts, jump hosts, port forwards, shell, sftp channel
  fs.rs           one Fs API over local disk and SFTP
  transfer.rs     copy file/dir between any two Fs, throttled progress, cancel
  ssh_config.rs   ~/.ssh/config -> bookmarks
src-tauri/        thin IPC adapter: commands.rs maps to core functions; main.rs gates every
                  command on the app lock in one place (gate_while_locked)
src/              React UI
  api.ts          the only place that calls invoke(); mirrors commands.rs
  types.ts        domain types (electerm's data shapes)
  store/          zustand state (index.ts) + plain action modules (data, bookmarks, tabs, sync, transport...)
  terminal/       a terminal session without React (session.ts) and its helpers: output pipeline,
                  shell integration, triggers, keys, logging, effective per-tab config
  common/         i18n, themes, shortcuts, default settings, helpers
  components/     UI, folders named after electerm's components
```

Conventions that keep this maintainable:

- **Dependencies point one way:** `components → store → api → (IPC) → commands → core`. Core never knows about Tauri, and components never call `invoke`.
- **Sessions are actors.** Every backend is `start(opts, input_rx, sink)`. It receives `Input::{Data, Resize, Close}` and emits `Output::{Data, Closed}`. To add a protocol, add one file and one `SessionOptions` variant; nothing else changes. Terminal bytes travel as raw `ArrayBuffer`s over a Tauri channel straight into `xterm.write`, with no JSON or string round-trip.
- **Forms are data.** The bookmark form (`bookmark-form/config.ts`) and the settings page (`setting/setting-tab.tsx`) are field lists rendered by one generic renderer, like electerm's `bookmark-form/config/*`. To add a field, add one line.
- **Collections are one table** (`store/collections.ts`: name, secret?, synced by which checkbox). State, loading, sync and encryption derive from it, and `collections.test.ts` checks it against `db.rs`. They share one CRUD path (`store/data.ts`: `addItem/editItem/delItems/updateItems`), which rolls the store back when a write fails.
- **Terminals are sessions, not components.** `terminal/session.ts` owns xterm, the backend session and everything between them; the React view only mounts it. Store code reaches a live terminal through `sessions.get(tabId)` and its methods (`input`, `focus`, ...), never through xterm.
- **Bookmark folders have one owner.** `store/bookmarks.ts` keeps every bookmark in exactly one folder (moves go through the pure `common/bookmark-groups.ts`) and applies folder defaults on save and read.
- **Sessions render flat**, keyed by tab id on one CSS grid (`layout/layout.tsx`). Moving a tab between split panes never remounts or disconnects it.

## Feature parity with electerm

| Area | Status |
|---|---|
| Local terminal (pty), SSH, telnet (option negotiation + auto-login), serial | ✅ |
| SSH auth: password, private key (+passphrase), ssh-agent, default identities, keyboard-interactive (answers with password), profiles | ✅ |
| known_hosts: trust on first use, refuses changed keys | ✅ (no "accept fingerprint?" dialog yet) |
| Jump hosts (connection hopping), local port forwarding (`-L`) | ✅ |
| Remote (`-R`) / dynamic SOCKS (`-D`) forwarding, proxy, X11, agent forwarding | ❌ |
| SFTP / local file manager: dual pane, sort, hidden files, rename, delete, mkdir, touch, chmod, edit text file, drag & drop between panes, conflict prompt (overwrite / rename / skip) | ✅ |
| Transfer queue (5 parallel), progress, speed, cancel, folder recursion | ✅ |
| Tabs: add, close, close others/right, duplicate, reload, rename, drag reorder, middle-click close, status dot | ✅ |
| Split layouts (8 electerm layouts), move tab between panes | ✅ (pane sizes are fixed, not draggable) |
| Bookmarks: groups, sub-groups, search, drag into groups, open group, duplicate | ✅ |
| Bookmark import/export (electerm JSON), load `~/.ssh/config` | ✅ |
| History, quick connect (`user@host:port`, `ssh://`, `telnet://`) | ✅ |
| Terminal themes: built-ins, 300 iTerm themes, editor, import/export text format, UI theming | ✅ |
| Quick commands (multi-step with delays, labels, input-only), run scripts after connect | ✅ |
| Terminal: search (case/word/regex), copy/paste, copy-on-select, links, unicode 11, WebGL or DOM renderer | ✅ |
| Settings (general / terminal / shortcuts), 16 languages, app zoom, restore sessions on start | ✅ |
| Keyboard shortcuts (electerm defaults) | ✅ (not rebindable yet) |
| Frameless window with custom controls | ✅ |
| zmodem / trzsz, session logging, terminal background image, batch input, broadcast | ❌ |
| FTP, RDP, VNC, Spice, web tabs | ❌ |
| Settings sync (GitHub / Gitee / WebDAV / custom), workspaces, triggers, widgets, AI, MCP | ❌ |
| Remote monitor / terminal info, sftp address bookmarks, non-UTF-8 encodings, auto update | ❌ |

## Security notes

- Bookmarks (including passwords and keys) are stored in the app config dir as `0600` JSON. Electerm only obfuscates them, and so far this port doesn't even do that. OS keychain integration is on the to-do list.
- The DB only accepts a fixed set of collection names, so the webview can't write arbitrary files through it.
- Open-tab secrets are never written to localStorage. Restored tabs are re-read from their bookmark.

## Scripted UI checks (debug builds only)

`TERMINULL_DEV_EVAL=/path/file.js npx tauri dev` evaluates `file.js` in the webview every time the file changes. Dev builds also expose `window.__app = { store, tabs }` and `window.__terminals`. To run it without a visible window on KDE, start a headless compositor with `kwin_wayland --virtual --xwayland --socket t` and launch with `WAYLAND_DISPLAY=t GDK_BACKEND=x11 DISPLAY=:<its X display>`.
