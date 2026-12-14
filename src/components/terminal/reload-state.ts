/** restoreTerminalSessionOnReload helpers (electerm terminal/ssh-reload-state.js). */
import type { Terminal } from '@xterm/xterm'
import type { SerializeAddon } from '@xterm/addon-serialize'

/** `cd` back for a posix remote shell; '' for a path we won't type (control chars, too long) */
export function restoreCwdCommand (cwd: string) {
  if (!cwd || cwd.length > 4096 || [...cwd].some(c => c < ' ' || c === '\x7f')) return ''
  return `cd -- '${cwd.replace(/'/g, `'"'"'`)}'`
}

/** the normal screen with colors, plus a full-screen app's text (not its modes) */
export function screenSnapshot (term: Terminal, serialize: SerializeAddon) {
  let screen = ''
  try {
    screen = serialize.serialize({ scrollback: term.options.scrollback, excludeAltBuffer: true, excludeModes: true })
    const b = term.buffer.active
    if (b.type === 'alternate') {
      const lines: string[] = []
      for (let i = 0; i < b.length; i++) lines.push(b.getLine(i)?.translateToString(true) || '')
      while (lines.length && !lines[lines.length - 1]) lines.pop()
      if (lines.length) screen += (screen ? '\r\n' : '') + lines.join('\r\n')
    }
  } catch (e) {
    console.warn('terminal snapshot failed', e)
  }
  return screen
}
