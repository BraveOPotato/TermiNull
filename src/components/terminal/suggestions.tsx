/**
 * Command suggestions under the cursor (electerm terminal-command-dropdown.jsx
 * + term-suggestions.js): while typing, offer history (H), batch inputs (B)
 * and quick commands (Q) that start with the typed text.
 * At a password prompt it lists saved bookmark passwords instead (PW).
 *
 * ponytail: no AI suggestions yet; they come with the AI feature.
 */
import { useEffect } from 'react'
import { CloseCircleOutlined } from '@ant-design/icons'
import classnames from 'classnames'
import type { Terminal } from '@xterm/xterm'
import { get, set, useStore } from '../../store'
import { deleteCmdHistory } from '../../store/commands'
import { terminals } from './registry'
import type { SuggestState } from '../../types'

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

interface Item { command: string, type: 'H' | 'B' | 'Q' | 'PW', hint?: string }

/** Unique saved passwords, labelled user@host:port. */
function passwords (): Item[] {
  const seen = new Set<string>()
  return get().bookmarks.filter(b => b.password && !seen.has(b.password) && seen.add(b.password)).map(b => ({
    command: b.password!, type: 'PW', hint: [b.username, [b.host, b.port].filter(Boolean).join(':')].filter(Boolean).join('@')
  }))
}

function items (cmd: string): Item[] {
  const { terminalCommandHistory, batchInputs, quickCommands } = get()
  const seen = new Set<string>()
  const out: Item[] = []
  const add = (list: string[], type: Item['type']) => {
    for (const c of list) {
      if (c && c.startsWith(cmd) && !seen.has(c)) { seen.add(c); out.push({ command: c, type }) }
    }
  }
  add(terminalCommandHistory.map(x => x.cmd), 'H')
  add(batchInputs, 'B')
  add(quickCommands.flatMap(q => (q.commands || []).map(c => c.command || '')), 'Q')
  return out
}

/** Replace the typed text with `command` (only the missing tail when it extends it); a password is sent with Enter. */
function pick (tabId: string, item: Item) {
  const { command } = item
  const h = terminals.get(tabId)
  if (!h) return closeSuggestions()
  if (item.type === 'PW') {
    h.input(command + '\r')
    h.term.focus()
    return closeSuggestions()
  }
  const typed = currentInput(h.term)
  h.input(typed && command.startsWith(typed) ? command.slice(typed.length) : '\b'.repeat(typed.length) + command)
  h.term.focus()
  closeSuggestions()
}

export default function Suggestions () {
  const s = useStore(st => st.suggest)
  useStore(st => st.terminalCommandHistory)

  useEffect(() => {
    if (!s) return
    const onClick = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest('.terminal-suggestions-wrap')) closeSuggestions() }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeSuggestions() }
    document.addEventListener('click', onClick)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('click', onClick); document.removeEventListener('keydown', onKey) }
  }, [!!s])

  if (!s) return null
  const list = s.password ? passwords() : items(s.cmd)
  if (!list.length) return null
  if (s.reverse) list.reverse()
  return (
    <div className={classnames('terminal-suggestions-wrap', { reverse: s.reverse })} style={s.pos}>
      <div className='terminal-suggestions-list'>
        {list.map(x => (
          <div key={x.type + x.command} className='suggestion-item' onClick={() => pick(s.tabId, x)}>
            <span className='suggestion-command'>{x.type === 'PW' ? '•'.repeat(Math.min(12, x.command.length)) + (x.hint ? ` (${x.hint})` : '') : x.command}</span>
            <span className='suggestion-type'>{x.type}</span>
            {x.type === 'H' && (
              <CloseCircleOutlined className='suggestion-delete' onClick={e => { e.stopPropagation(); deleteCmdHistory(x.command) }} />
            )}
          </div>
        ))}
      </div>
    </div>
  )
}
