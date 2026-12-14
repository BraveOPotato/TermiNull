/**
 * Session log: every finished line of terminal output, as plain text
 * (electerm's session-base.js does the same through a headless xterm; we have
 * the real one). Wrapped rows are joined back into one line. Writes are
 * batched once a second.
 */
import type { Terminal } from '@xterm/xterm'
import * as api from '../../api'

const pad = (n: number) => String(n).padStart(2, '0')
function stamp () {
  const d = new Date()
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** `title_host_id`, safe as a file name. */
export function logName (tab: { id: string, title?: string, host?: string }) {
  return [tab.title, tab.host, tab.id].filter(Boolean).join('_').replace(/[/\\?%*:|"<>\x00-\x1f]/g, '_')
}

export class SessionLog {
  private pending = ''
  private timer: ReturnType<typeof setInterval>
  private sub: { dispose: () => void }

  constructor (term: Terminal, readonly path: string, readonly timestamp: () => boolean) {
    this.sub = term.onLineFeed(() => {
      const b = term.buffer.active
      let row = b.baseY + b.cursorY - 1
      if (row < 0) return
      const last = row
      while (row > 0 && b.getLine(row)?.isWrapped) row--
      let text = ''
      for (let i = row; i <= last; i++) text += b.getLine(i)?.translateToString(true) ?? ''
      this.pending += (this.timestamp() ? `[${stamp()}] ` : '') + text + '\n'
    })
    this.timer = setInterval(() => this.flush(), 1000)
  }

  flush () {
    if (!this.pending) return
    const text = this.pending
    this.pending = ''
    api.logAppend(this.path, text).catch(e => console.error('session log', e))
  }

  dispose () {
    this.sub.dispose()
    clearInterval(this.timer)
    this.flush()
  }
}

/** Whole scrollback as text (for "save terminal log to file"). */
export function bufferText (term: Terminal) {
  const b = term.buffer.active
  const lines: string[] = []
  for (let i = 0; i < b.length; i++) {
    const l = b.getLine(i)
    if (!l) continue
    const s = l.translateToString(true)
    if (l.isWrapped && lines.length) lines[lines.length - 1] += s
    else lines.push(s)
  }
  return lines.join('\n').replace(/\n+$/, '') + '\n'
}
