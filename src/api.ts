/**
 * Typed wrappers over the Rust IPC commands (src-tauri/src/commands.rs).
 * This is the only file that calls `invoke`; components go through it.
 */
import { invoke, Channel } from '@tauri-apps/api/core'
import type { FileEntry, Collection, SessionOptions } from './types'

export interface AppInfo {
  platform: 'linux' | 'macos' | 'windows' | string
  home: string
  defaultShell: string
  version: string
  dataDir: string
  argv: string[]
  /** Cargo package.repository; the update check uses it */
  repository: string
}

export const appInfo = () => invoke<AppInfo>('app_info')
export interface InstallCommandStatus { installed: boolean, stale: boolean, blocked: boolean, binDir: string, inPath: boolean }
/** the `terminull` command on PATH */
export const installCommand = (action: 'status' | 'install' | 'uninstall') => invoke<InstallCommandStatus>('install_command', { action })
/** url scheme handlers (ssh://, telnet://, terminull://...) -> registered? */
export const deepLink = (action: 'status' | 'register' | 'unregister') => invoke<Record<string, boolean>>('deep_link', { action })
export interface GeneratedKey { privateKeyPath: string, publicKeyPath: string, privateKey: string, publicKey: string, type: string }
/** new ssh key pair on disk (never overwrites; `id_x` -> `id_x_1`) */
export const generateSshKey = (options: { type: string, bits: number, dir: string, fileName: string, passphrase: string, comment: string }) =>
  invoke<GeneratedKey>('generate_ssh_key', { options })
export const localDirSize = (path: string) => invoke<number>('local_dir_size', { path })
/** login password (app lock) */
export const authState = () => invoke<{ required: boolean, unlocked: boolean }>('auth_state')
export const authUnlock = (password: string) => invoke<boolean>('auth_unlock', { password })
/** '' removes it */
export const authSetPassword = (password: string) => invoke<void>('auth_set_password', { password })
// ---------- settings sync ----------
export interface SyncRequest { proxy: string, target: Record<string, unknown> & { type: string } }
export interface SyncRemote { id?: string, url?: string, files: Record<string, string> }
export const syncTest = (req: SyncRequest) => invoke<void>('sync_test', { req })
/** `names`: files wanted (WebDAV can't list) */
export const syncDownload = (req: SyncRequest, names: string[]) => invoke<SyncRemote>('sync_download', { req, names })
export const syncUpload = (req: SyncRequest, files: Record<string, string>) => invoke<void>('sync_upload', { req, files })
/** electerm's sync password format (gcm:iv:salt:tag:ct) */
export const syncEncrypt = (text: string, pass: string) => invoke<string>('sync_encrypt', { text, pass })
export const syncDecrypt = (text: string, pass: string) => invoke<string>('sync_decrypt', { text, pass })
export const fontFamilies = () => invoke<string[]>('font_families')
/** electerm's debug setting: verbose backend logs */
export const setHotkey = (hotkey: string) => invoke<boolean>('set_hotkey', { hotkey })
export interface LocalInfo { os: string, hostname: string, kernel: string, arch: string, shell: string, shellVersion: string }
/** this machine's os / shell, for a local tab's info panel */
export const localInfo = (shell = '') => invoke<LocalInfo>('local_info', { shell })
export const setDebug = (on: boolean) => invoke<void>('set_debug', { on })

// ---------- db ----------
export const db = {
  find: <T>(collection: Collection) => invoke<T[]>('db_find', { collection }),
  upsert: (collection: Collection, docs: object[]) => invoke<void>('db_upsert', { collection, docs }),
  update: (collection: Collection, id: string, patch: object) => invoke<void>('db_update', { collection, id, patch }),
  remove: (collection: Collection, ids: string[]) => invoke<void>('db_remove', { collection, ids }),
  replace: (collection: Collection, docs: object[]) => invoke<void>('db_replace', { collection, docs })
}

export const configGet = () => invoke<Record<string, unknown>>('config_get')
export const configSave = (patch: object) => invoke<Record<string, unknown>>('config_save', { patch })

// ---------- sessions ----------
/** A question from the backend (host key, OTP, password). */
export interface PromptEvent {
  id: string
  options: {
    name: string
    instructions: string[]
    prompts: { prompt: string, echo: boolean }[]
    mode?: 'confirm'
    submitText?: string
  }
}
/** crates/core/src/session/transfer.rs */
export type TransferEvent =
  | { event: 'start', receive: boolean, protocol: 'zmodem' | 'trzsz' | 'trzsz-dir' }
  | { event: 'progress', name: string, path: string, size: number, done: number, complete: boolean }
  | { event: 'end', error: string | null }
export type TransferReply =
  | { action: 'receive', dir: string } | { action: 'send', files: string[] }
  | { action: 'xmodemReceive', dir: string } | { action: 'xmodemSend', file: string }
  | { action: 'cancel' }
export const sessionTransfer = (id: string, reply: TransferReply) => invoke<void>('session_transfer', { id, reply })

export function sessionStart (
  id: string,
  opts: SessionOptions,
  codec: { encode: string, txLineEnding: string, rxLineEnding: string },
  onData: (data: Uint8Array) => void,
  onClose: (reason: string | null) => void,
  onPrompt: (p: PromptEvent) => void,
  onTransfer: (e: TransferEvent) => void = () => {}
) {
  const data = new Channel<ArrayBuffer>()
  data.onmessage = buf => onData(new Uint8Array(buf))
  const close = new Channel<string | null>()
  close.onmessage = onClose
  const prompt = new Channel<PromptEvent>()
  prompt.onmessage = onPrompt
  const transfer = new Channel<TransferEvent>()
  transfer.onmessage = onTransfer
  return invoke<void>('session_start', { id, opts, codec, onData: data, onClose: close, onPrompt: prompt, onTransfer: transfer })
}
/** Empty `results` = cancel. */
export const sessionPromptReply = (id: string, results: string[]) => invoke<void>('session_prompt_reply', { id, results })
export const sessionWrite = (id: string, data: string) => invoke<void>('session_write', { id, data })
export const sessionWriteBinary = (id: string, data: string) =>
  invoke<void>('session_write_binary', { id, data: Array.from(data, c => c.charCodeAt(0) & 255) })
export const sessionResize = (id: string, cols: number, rows: number) => invoke<void>('session_resize', { id, cols, rows })
export const sessionSetEncoding = (id: string, encode: string) => invoke<void>('session_set_encoding', { id, encode })
export type SerialMode = 'ascii' | 'hex' | 'dec' | 'bin'
export interface SerialState {
  dtr: boolean, rts: boolean, cts: boolean, dsr: boolean, dcd: boolean
  mode: SerialMode, ascii: boolean, start: number | null, stop: number | null, error: string | null
}
export type SerialCmd =
  | { cmd: 'set', dtr?: boolean, rts?: boolean, brk?: boolean }
  | { cmd: 'view', mode?: SerialMode, ascii?: boolean, start?: number | null, stop?: number | null }
  | { cmd: 'get' }
/** serial toolbar: control lines, modem status, view of received data */
export const sessionSerial = (id: string, cmd: SerialCmd) => invoke<SerialState>('session_serial', { id, cmd })
export const sessionClose = (id: string) => invoke<void>('session_close', { id })
export interface SshConfigHost { title: string, host: string, port: number, username: string, identityFile: string, proxyJump: string }
export const sshConfigHosts = () => invoke<SshConfigHost[]>('ssh_config_hosts')
export const sshAlgorithms = () => invoke<Record<'kex' | 'cipher' | 'hmac' | 'serverHostKey' | 'compress', string[]>>('ssh_algorithms')
export const serialList = () => invoke<{ path: string, manufacturer?: string }[]>('serial_list')

// ---------- file system ("local" or an ssh session id) ----------
export interface FtpOptions { host?: string, port: number, user: string, password: string, secure: boolean, encode: string, proxy: string }
/** connects an ftp tab; returns the start folder */
export const ftpOpen = (id: string, options: FtpOptions) => invoke<string>('ftp_open', { id, options })
export const sftpOpen = (id: string) => invoke<string>('sftp_open', { id })
export const fs = {
  home: (fsId: string) => invoke<string>('fs_home', { fsId }),
  list: (fsId: string, path: string) => invoke<FileEntry[]>('fs_list', { fsId, path }),
  stat: (fsId: string, path: string) => invoke<FileEntry>('fs_stat', { fsId, path }),
  mkdir: (fsId: string, path: string) => invoke<void>('fs_mkdir', { fsId, path }),
  touch: (fsId: string, path: string) => invoke<void>('fs_touch', { fsId, path }),
  rename: (fsId: string, from: string, to: string) => invoke<void>('fs_rename', { fsId, from, to }),
  remove: (fsId: string, path: string) => invoke<void>('fs_remove', { fsId, path }),
  chmod: (fsId: string, path: string, mode: number) => invoke<void>('fs_chmod', { fsId, path, mode }),
  readText: (fsId: string, path: string) => invoke<string>('fs_read_text', { fsId, path }),
  readBytes: (fsId: string, path: string) => invoke<ArrayBuffer>('fs_read_bytes', { fsId, path }),
  writeText: (fsId: string, path: string, text: string) => invoke<void>('fs_write_text', { fsId, path, text })
}

export const logAppend = (path: string, text: string) => invoke<void>('log_append', { path, text })

// ---------- transfers ----------
export function transferStart (
  id: string, srcFs: string, from: string, dstFs: string, to: string,
  onProgress: (done: number, total: number) => void
) {
  const ch = new Channel<[number, number]>()
  ch.onmessage = ([d, t]) => onProgress(d, t)
  return invoke<void>('transfer_start', { id, srcFs, from, dstFs, to, onProgress: ch })
}
export const transferCancel = (id: string) => invoke<void>('transfer_cancel', { id })

export interface TunnelState {
  id: string
  sshTunnel: import('./types').SshTunnel
  status: 'stopped' | 'starting' | 'running' | 'stopping' | 'error'
  error?: string
}

/** Live tunnel control of an ssh session (`list`, `add`, `start`, `stop`, `remove`). */
export const sshTunnel = (id: string, command: string, opts: { tunnelId?: string, tunnel?: import('./types').SshTunnel } = {}) =>
  invoke<TunnelState[]>('ssh_tunnel', { id, command, ...opts })

/** stdout of `cmd` run on an ssh session's connection */
export interface ExecOutput { stdout: string, stderr: string, exitCode: number | null, timedOut: boolean }
/** a command on its own ssh channel (not typed into the terminal) */
export const sshExec = (id: string, cmd: string, timeoutMs?: number) => invoke<ExecOutput>('ssh_exec', { id, cmd, timeoutMs })
