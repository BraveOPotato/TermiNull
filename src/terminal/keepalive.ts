/**
 * electerm's session "keepalive" toggle (attach-addon-custom.js): when both
 * directions have been idle for 3s, send a newline so a remote shell's TMOUT
 * never fires, and hide the re-printed prompt. Never fires over input the
 * user hasn't submitted, in full-screen apps, or right after typing.
 */
import type { Terminal } from '@xterm/xterm'

const interval = 3000

export class Keepalive {
  private timer = 0
  private lastData = Date.now()
  private lastInput = Date.now()
  /** chars typed since the last Enter */
  private pending = 0
  /** the bare prompt line: absolute row + length, sampled while nothing is pending */
  private baseline: { row: number, length: number } | null = null
  /** output arriving before this time is the echo of our newline: dropped */
  suppressUntil = 0

  constructor (private term: Terminal, private send: (d: string) => void) {}

  set (on: boolean) {
    clearInterval(this.timer)
    this.timer = on ? window.setInterval(this.check, interval) : 0
  }

  onInput (d: string) {
    this.lastInput = Date.now()
    this.pending = /[\r\n]/.test(d) ? 0 : this.pending + d.length
  }

  /** call after a chunk of output has been parsed */
  onOutput () {
    this.lastData = Date.now()
    if (this.pending) return
    const line = this.line()
    this.baseline = line && { row: line.row, length: line.text.length }
  }

  private line () {
    const b = this.term.buffer.active
    if (b.type === 'alternate') return null
    const row = b.baseY + b.cursorY
    const l = b.getLine(row)
    return l ? { row, text: l.translateToString(true) } : null
  }

  private dirty () {
    if (this.pending || this.term.buffer.active.type === 'alternate') return true
    const l = this.line()
    const b = this.baseline
    return !l || !b || l.row !== b.row || l.text.length > b.length
  }

  private check = () => {
    const now = Date.now()
    if (now - this.lastData < interval || now - this.lastInput < interval || this.dirty()) return
    this.suppressUntil = now + 500
    this.send('\n')
  }

  dispose () { this.set(false) }
}
