/**
 * Live terminals by tab id. Lets non-terminal UI (quick commands, footer,
 * shortcuts) send input to a terminal without prop drilling.
 */
import type { Terminal } from '@xterm/xterm'
import type { SearchAddon } from '@xterm/addon-search'
import type { createTransferUi } from './transfer-ui'

export interface TermHandle {
  term: Terminal
  search: SearchAddon
  /** send as if typed */
  input: (text: string) => void
  openSearch: () => void
  /** decoded output listeners (quick command wait steps) */
  taps: Set<(text: string) => void>
  /** ZMODEM / XMODEM state and the XMODEM start */
  transfer: ReturnType<typeof createTransferUi>
  /** screen + cwd for restoreTerminalSessionOnReload */
  reloadState: () => { cwd: string, screen: string }
  /** session log to file: `path()` is '' while off */
  log: {
    path: () => string
    defaultPath: () => string
    start: (path?: string) => void
    stop: () => void
    stamp: () => boolean
    setStamp: (v: boolean) => void
  }
}

export const terminals = new Map<string, TermHandle>()

// exposed for scripted UI checks in dev builds
if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__terminals = terminals
