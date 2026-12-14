/**
 * Key handling inside a terminal that xterm doesn't do the electerm way
 * (shortcut-handler.js): copy / paste / search chords, backspace sequence,
 * Shift+Enter text, Alt+arrow word moves, typing over a selection.
 */
import type { Terminal } from '@xterm/xterm'
import { isMac } from '../../common/constants'
import { isShortcut } from '../../common/shortcuts'

export function backspaceSequence (mode: string, shift = false) {
  return (mode === '^H') !== shift ? '\x08' : '\x7f'
}

/** `\n`, `\t`, `\r`, `\\`, `\xHH` escapes -> characters. */
export function unescapeText (text: string) {
  return text.replace(/\\(x[0-9a-fA-F]{2}|.)/g, (_, c: string) =>
    c.length === 3 ? String.fromCharCode(parseInt(c.slice(1), 16)) : ({ n: '\n', t: '\t', r: '\r', '\\': '\\' } as Record<string, string>)[c] ?? '\\' + c)
}

export interface KeyActions {
  send: (data: string) => void
  copy: () => void
  paste: () => void
  pasteSelected: () => void
  search: () => void
  clear: () => void
  /** full-screen app running: peek at the normal buffer */
  showNormalBuffer: () => void
  config: () => { backspaceMode: string, shiftEnterMode: string }
}

/** For `term.attachCustomKeyEventHandler`: false = handled, xterm skips it. */
export function keyHandler (term: Terminal, a: KeyActions) {
  return (ev: KeyboardEvent): boolean => {
    if (ev.type !== 'keydown' || ev.isComposing) return true
    const { ctrlKey: ctrl, shiftKey: shift, altKey: alt, metaKey: meta, code, key } = ev
    const altBuffer = term.buffer.active.type === 'alternate'
    const done = () => { ev.preventDefault(); ev.stopPropagation(); return false }

    // clipboard: ctrl+shift+c/v everywhere, plain ctrl+c copies only with a selection
    if (ctrl && shift && code === 'KeyC') { a.copy(); return done() }
    if (ctrl && shift && code === 'KeyV') { a.paste(); return done() }
    if (isMac && meta && code === 'KeyC') { a.copy(); return done() }
    if (!isMac && ctrl && !shift && !alt && code === 'KeyC' && term.hasSelection() && !altBuffer) { a.copy(); term.clearSelection(); return done() }
    if (altBuffer && isShortcut('terminal_showNormalBuffer', ev)) { a.showNormalBuffer(); return done() }
    if (altBuffer) return true // full-screen apps own the keyboard
    if (isShortcut('terminal_search', ev)) { a.search(); return done() }
    if (isShortcut('terminal_clear', ev)) { a.clear(); return done() }
    if (isShortcut('terminal_pasteSelected', ev)) { a.pasteSelected(); return done() }

    if (key === 'Backspace' && !alt && !ctrl) {
      if (typeOverSelection(term, ev, a.send)) return done()
      a.send(backspaceSequence(a.config().backspaceMode, shift))
      term.scrollToBottom()
      return done()
    }
    if (key === 'Enter' && shift && !ctrl && !alt && !meta) {
      a.send(unescapeText(a.config().shiftEnterMode || '\\n'))
      term.scrollToBottom()
      return done()
    }
    if ((key === 'ArrowLeft' || key === 'ArrowRight') && alt && !ctrl && !shift && !meta) {
      const left = key === 'ArrowLeft'
      a.send(isMac ? (left ? '\x1bb' : '\x1bf') : (left ? '\x1b[1;5D' : '\x1b[1;5C'))
      return done()
    }
    if (!ctrl && !meta && !alt && typeOverSelection(term, ev, a.send)) return done()
    return true
  }
}

/**
 * A selection on the prompt line + a printable / delete key: move the cursor
 * there, delete the selected cells, then type. Mirrors electerm.
 */
function typeOverSelection (term: Terminal, ev: KeyboardEvent, send: (d: string) => void) {
  const printable = ev.key.length === 1
  if (!term.hasSelection() || !(printable || ev.key === 'Backspace' || ev.key === 'Delete')) return false
  const pos = term.getSelectionPosition()
  const b = term.buffer.active
  // xterm returns 0-based absolute rows here, despite the typings
  const row = b.baseY + b.cursorY
  if (!pos || pos.start.y !== row || pos.end.y !== row) return false
  const [from, to] = [Math.min(pos.start.x, pos.end.x), Math.max(pos.start.x, pos.end.x)]
  if (from === to) return false
  const move = from - b.cursorX
  send((move > 0 ? '\x1b[C'.repeat(move) : '\x1b[D'.repeat(-move)) + '\x1b[3~'.repeat(to - from) + (printable ? ev.key : ''))
  term.clearSelection()
  return true
}
