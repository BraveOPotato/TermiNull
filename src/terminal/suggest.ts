/**
 * Command-suggestion state for a terminal: what is typed at the cursor, and
 * where the dropdown (components/terminal/suggestions.tsx) opens.
 */
import type { Terminal } from '@xterm/xterm'
import { get, set } from '../store'
import type { SuggestState } from '../types'

const promptEndings = ['$ ', '# ', '> ', '% ', '] ', ') ']

/** The typed command: the cursor line after the last prompt-looking ending. */
export function currentInput (term: Terminal) {
  const b = term.buffer.active
  const text = b.getLine(b.baseY + b.cursorY)?.translateToString(true, 0, b.cursorX) || ''
  const start = Math.max(0, ...promptEndings.map(e => { const i = text.lastIndexOf(e); return i < 0 ? 0 : i + e.length }))
  return text.slice(start)
}

/** Open (or refresh) the dropdown at the cursor of `term`, or close it. */
export function suggest (tabId: string, term: Terminal, password = false) {
  const cmd = password ? '' : currentInput(term)
  const el = term.element
  if ((!cmd && !password) || !el) return closeSuggestions()
  const r = el.getBoundingClientRect()
  const cw = r.width / term.cols
  const ch = r.height / term.rows
  const b = term.buffer.active
  const left = Math.floor(r.left + b.cursorX * cw)
  const top = Math.floor(r.top + (b.cursorY + 1) * ch)
  const [w, h] = [window.innerWidth, window.innerHeight]
  const reverse = top > h / 2
  const pos: SuggestState['pos'] = {
    ...(left > w / 2 ? { right: w - left } : { left }),
    ...(reverse ? { bottom: h - top + ch * 1.5 } : { top: top + ch })
  }
  set({ suggest: { tabId, cmd, pos, reverse, password } })
}

export const closeSuggestions = () => { if (get().suggest) set({ suggest: null }) }
