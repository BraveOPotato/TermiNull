/** Domain types, shared by store and components. Shapes follow electerm's. */

import type { Trigger } from './terminal/triggers'
import type { SavedStep } from './terminal/automation'

/**
 * Persisted collections, by name, with their item type. What each one holds
 * (secret? synced?) is in store/collections.ts.
 */
export interface Collections {
  bookmarks: Bookmark[]
  bookmarkGroups: BookmarkGroup[]
  terminalThemes: TerminalTheme[]
  quickCommands: QuickCommand[]
  profiles: Profile[]
  history: HistoryItem[]
  terminalCommandHistory: CmdHistoryItem[]
  triggers: Trigger[]
  workspaces: Workspace[]
  addressBookmarks: AddressBookmark[]
  transferHistory: TransferHistoryItem[]
}
export type Collection = keyof Collections

export type ConnectionType = 'local' | 'ssh' | 'telnet' | 'serial' | 'ftp' | 'web'
export type Pane = 'terminal' | 'fileManager'
export type TabStatus = 'processing' | 'success' | 'error'

export interface Hop {
  host: string
  port: number
  username?: string
  password?: string
  privateKey?: string
  privateKeyPath?: string
  passphrase?: string
  certificate?: string
  authType?: 'password' | 'privateKey' | 'profiles'
  profile?: string
}

export type TunnelKind = 'forwardLocalToRemote' | 'forwardRemoteToLocal' | 'dynamicForward' | 'remoteDynamicForward'
export interface SshTunnel {
  sshTunnel: TunnelKind
  sshTunnelLocalHost?: string
  sshTunnelLocalPort?: number
  sshTunnelRemoteHost?: string
  sshTunnelRemotePort?: number
  name?: string
}

/** A saved connection. Also the base of a Tab. */
export interface Bookmark {
  id: string
  type: ConnectionType
  title?: string
  color?: string
  /** brand logo slug (components/common/brand-icon.tsx) */
  icon?: string
  description?: string
  /** take unset fields from the folder's defaults; undefined = on */
  inherit?: boolean
  // ssh / telnet
  host?: string
  port?: number
  username?: string
  password?: string
  /** ftp login (electerm names it `user` there) */
  user?: string
  /** ftp: explicit FTPS */
  secure?: boolean
  // web
  url?: string
  useragent?: string
  hideAddressBar?: boolean
  authType?: 'password' | 'privateKey' | 'profiles'
  privateKey?: string
  privateKeyPath?: string
  passphrase?: string
  certificate?: string
  profile?: string
  useSshAgent?: boolean
  sshAgent?: string
  agentIdentity?: string
  agentForward?: boolean
  x11?: boolean
  proxy?: string
  proxyCommand?: string
  setEnv?: string
  interactiveValues?: string
  ignoreKeyboardInteractive?: boolean
  kex?: string[]
  cipher?: string[]
  hmac?: string[]
  serverHostKey?: string[]
  compress?: string[]
  encode?: string
  txLineEnding?: string
  rxLineEnding?: string
  loginPrompt?: string
  passwordPrompt?: string
  enableSsh?: boolean
  enableSftp?: boolean
  term?: string
  envLang?: string
  startDirectory?: string
  startDirectoryLocal?: string
  keepaliveInterval?: number
  connectionHoppings?: Hop[]
  sshTunnels?: SshTunnel[]
  runScripts?: { script: string, delay: number }[]
  /** quick commands that only show for this bookmark's tabs */
  quickCommands?: Omit<QuickCommand, 'id'>[]
  /** auto-response rules for this bookmark (electerm triggers) */
  triggers?: Trigger[]
  /** remote monitor: custom commands polled for this host */
  watchers?: import('./components/remote-monitor/watchers').Watcher[]
  /** no remote monitor bar / info sections for this host */
  disableRemoteMonitoring?: boolean
  // serial
  path?: string
  baudRate?: number
  dataBits?: number
  stopBits?: number
  parity?: string
  rtscts?: boolean
  xon?: boolean
  xoff?: boolean
  xany?: boolean
  closeSequence?: string
  closeSequenceDelay?: number
  // local
  exec?: string
  execArgs?: string[]
  execWindows?: string
  execMac?: string
  execLinux?: string
  execWindowsArgs?: string[]
  execMacArgs?: string[]
  execLinuxArgs?: string[]
  // terminal overrides
  fontSize?: number
  fontFamily?: string
  terminalBackground?: Partial<TermBg>
}

export type TermBg = Pick<Config, 'terminalBackgroundImagePath' | 'terminalBackgroundCoverMode' |
  'terminalBackgroundFilterOpacity' | 'terminalBackgroundFilterBlur' | 'terminalBackgroundFilterBrightness' |
  'terminalBackgroundFilterGrayscale' | 'terminalBackgroundFilterContrast' | 'terminalBackgroundText' |
  'terminalBackgroundTextSize' | 'terminalBackgroundTextColor' | 'terminalBackgroundTextFontFamily'>

export interface BookmarkGroup {
  id: string
  title: string
  bookmarkIds: string[]
  bookmarkGroupIds?: string[]
  color?: string
  level?: number
  /** bookmark fields this folder hands down (common/inherit.ts) */
  defaults?: Partial<Bookmark>
}

export interface Tab extends Bookmark {
  /** bookmark id this tab was opened from */
  srcId?: string
  /** restoreTerminalSessionOnReload: replayed and cleared by the next session */
  reloadState?: { cwd: string, screen: string }
  /** first connect opens a shell on this tab's ssh connection (cleared once used) */
  shareFrom?: string
  batch: number
  pane: Pane
  status: TabStatus
  /** why the session ended (shown in the reconnect banner) */
  error?: string
  /** failed before any output: the error shows as a centred card, not a banner over scrollback */
  neverConnected?: boolean
  /** bump to force reconnect */
  reloadCount: number
  /** creation number, shown as the tab badge */
  tabCount: number
  isPinned?: boolean
  // session toolbar state (electerm session-control.jsx)
  broadcastInput?: boolean
  keepaliveEnabled?: boolean
  wrapDisabled?: boolean
  sshSftpSplitView?: boolean
  sftpPathFollowSsh?: boolean
  /** shell cwd, from shell integration */
  cwd?: string
  /** per-session config overrides from the toolbar's more menu */
  /** per-session on/off of global triggers (memory only) */
  triggerOverrides?: Record<string, boolean>
  terminalOverrides?: Partial<Pick<Config, 'backspaceMode' | 'shiftEnterMode' | 'showCmdSuggestions' | 'disableKeywordHighlight' | 'mouseEventsRequireAlt'>>
}

export interface TerminalTheme {
  id: string
  name: string
  themeConfig: Record<string, string>
  uiThemeConfig: Record<string, string>
  readonly?: boolean
}

export interface QuickCommand {
  id: string
  name: string
  /** steps; a step without `type` is a command (electerm's old shape) */
  commands: SavedStep[]
  /** oldest shape: one command */
  command?: string
  labels?: string[]
  /** old: no Enter after command steps without their own `enter` */
  inputOnly?: boolean
  clickCount?: number
  /** keyboard combo that runs it, see common/shortcuts.ts */
  shortcut?: string
}

/** a named layout + the bookmark tabs of each pane */
export interface Workspace {
  id: string
  name: string
  layout: string
  tabsByBatch: Record<string, { srcId: string, sshSftpSplitView?: boolean }[]>
  createdAt?: number
  updatedAt?: number
}

/** a starred sftp folder; host '' = local */
export interface AddressBookmark {
  id: string
  addr: string
  host: string
  isGlobal?: boolean
}

/** a finished transfer (electerm transferHistory) */
export interface TransferHistoryItem {
  id: string
  title: string
  typeFrom: 'local' | 'remote'
  typeTo: 'local' | 'remote'
  host: string
  fromPath: string
  toPath: string
  size: number
  startTime: number
  finishTime: number
  /** bytes per second */
  speed: number
  status: 'done' | 'error' | 'cancelled'
  error?: string
}

export interface Profile {
  id: string
  name: string
  username?: string
  password?: string
  privateKey?: string
  passphrase?: string
}

export interface HistoryItem {
  id: string
  time: number
  tab: Partial<Bookmark>
}

export interface FileEntry {
  name: string
  size: number
  modifyTime: number
  accessTime: number
  mode: number
  owner?: number
  group?: number
  isDirectory: boolean
  isSymbolicLink: boolean
}

export interface Transfer {
  id: string
  /** 'upload' | 'download' | 'local' | 'remote' */
  typeFrom: 'local' | 'remote'
  typeTo: 'local' | 'remote'
  srcFs: string
  dstFs: string
  fromPath: string
  toPath: string
  title: string
  isDirectory: boolean
  transferred: number
  total: number
  startTime: number
  status: 'pending' | 'running' | 'done' | 'error' | 'cancelled'
  error?: string
  /** tab id, to refresh its file lists on completion */
  tabId: string
}

/** Mirrors `SessionOptions` in crates/core/src/session/mod.rs */
export type SessionOptions = { type: ConnectionType, cols: number, rows: number } & Record<string, unknown>

export type Config = typeof import('./common/default-setting').default & Record<string, unknown>

/** A command the shell ran (from shell integration), electerm's terminalCommandHistory. */
export interface CmdHistoryItem {
  id: string
  cmd: string
  count: number
  lastUseTime: string
}

/** The command suggestion dropdown (one for the app, at the active terminal's cursor). */
export interface SuggestState {
  tabId: string
  /** typed text the suggestions must start with */
  cmd: string
  /** fixed-position CSS: left/right + top/bottom */
  pos: { left?: number, right?: number, top?: number, bottom?: number }
  /** opened upwards (cursor in the lower half) */
  reverse: boolean
  /** at a password prompt: offer saved bookmark passwords instead */
  password?: boolean
}
