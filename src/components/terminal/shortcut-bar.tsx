/**
 * Touch shortcut bar (electerm terminal/shortcut-bar*.jsx): keys a soft
 * keyboard lacks (Esc, Ctrl+x, arrows, F-keys), shown above the on-screen
 * keyboard once one is seen covering a terminal. Mouse desktops never see it.
 */
import { useEffect, useRef, useState } from 'react'
import { Button, Modal, Tag } from 'antd'
import { DownOutlined, EditOutlined } from '@ant-design/icons'
import { t } from '../../common/i18n'
import { get, useStore } from '../../store'
import { backspaceSequence } from '../../terminal/keys'
import { effectiveConfig } from '../../terminal/effective-config'
import { sessions } from '../../terminal/session'

const ESC = '\x1b'
interface Key { id: string, label: string, data: string }

const nav: Key[] = [
  ['esc', 'Esc', ESC], ['tab', 'Tab', '\t'], ['enter', 'Enter', '\r'], ['space', 'Space', ' '], ['backspace', 'Bksp', '\x7f'],
  ['arrow-up', '↑', ESC + '[A'], ['arrow-down', '↓', ESC + '[B'], ['arrow-right', '→', ESC + '[C'], ['arrow-left', '←', ESC + '[D'],
  ['home', 'Home', ESC + '[H'], ['end', 'End', ESC + '[F'], ['pageup', 'PgUp', ESC + '[5~'], ['pagedown', 'PgDn', ESC + '[6~'],
  ['insert', 'Ins', ESC + '[2~'], ['delete', 'Del', ESC + '[3~']
].map(([id, label, data]) => ({ id, label, data }))
const ctrl: Key[] = [...'abcdefghijklmnopqrstuvwxyz'].map(c => ({ id: 'ctrl+' + c, label: 'Ctrl+' + c.toUpperCase(), data: String.fromCharCode(c.charCodeAt(0) - 96) }))
const fkeys: Key[] = ['OP', 'OQ', 'OR', 'OS', '[15~', '[17~', '[18~', '[19~', '[20~', '[21~', '[23~', '[24~']
  .map((s, i) => ({ id: 'f' + (i + 1), label: 'F' + (i + 1), data: ESC + s }))
const punct: Key[] = [...':;/~|\\`\'".,(){}[]<>=+-_*&^%$#@!?'].map(c => ({ id: 'char-' + c.charCodeAt(0), label: c, data: c }))
export const candidates = [...nav, ...ctrl, ...fkeys, ...punct]

const DEFAULT_IDS = ['esc', 'tab', 'ctrl+c', 'ctrl+v', 'ctrl+z', 'ctrl+y', 'ctrl+a', 'ctrl+x', 'ctrl+s', 'ctrl+f', 'ctrl+r', 'ctrl+g',
  'ctrl+h', 'ctrl+n', 'ctrl+p', 'ctrl+l', 'enter', 'char-58', 'arrow-up', 'arrow-down', 'arrow-left', 'arrow-right',
  'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8', 'f9', 'f10', 'f11', 'f12']
const LS_KEY = 'shortcut-bar-buttons'

function load (): Key[] {
  try {
    const saved = JSON.parse(localStorage.getItem(LS_KEY) || 'null')
    if (Array.isArray(saved) && saved.length) return saved
  } catch { /* fall through */ }
  return DEFAULT_IDS.map(id => candidates.find(c => c.id === id)!)
}

/** in application cursor mode (vim, less) arrows / Home / End are ESC O x */
export function keyData (k: Key, appCursor: boolean, backspaceMode: string) {
  if (k.id === 'backspace') return backspaceSequence(backspaceMode)
  return appCursor ? k.data.replace(/^\x1b\[([ABCDHF])$/, ESC + 'O$1') : k.data
}

function send (k: Key) {
  const s = get()
  const tab = s.tabs.find(x => x.id === s.activeTabIds[s.currentBatch])
  const h = tab && sessions.get(tab.id)
  if (!h) return
  h.input(keyData(k, h.applicationCursor, effectiveConfig(s.config, tab).backspaceMode))
}

const KEYBOARD_MIN = 120

function Edit ({ active, onSave, onCancel }: { active: Key[], onSave: (k: Key[]) => void, onCancel: () => void }) {
  const [ids, setIds] = useState(active.map(k => k.id))
  const toggle = (id: string) => setIds(v => v.includes(id) ? v.filter(x => x !== id) : [...v, id])
  return (
    <Modal open title={t('edit')} onCancel={onCancel} onOk={() => onSave(ids.map(id => candidates.find(c => c.id === id)!).filter(Boolean))}
      footer={(_, { OkBtn, CancelBtn }) => <><Button onClick={() => setIds(DEFAULT_IDS)}>{t('reset')}</Button><CancelBtn /><OkBtn /></>}
    >
      <div className='shortcut-bar-edit'>
        {candidates.map(c => (
          <Tag.CheckableTag key={c.id} checked={ids.includes(c.id)} onChange={() => toggle(c.id)}>{c.label}</Tag.CheckableTag>
        ))}
      </div>
    </Modal>
  )
}

/**
 * ponytail: no custom combo builder (Ctrl+Shift+x, tmux prefix sequences) in
 * the edit modal; add when someone needs a key the library lacks.
 */
function Bar () {
  const [buttons, setButtons] = useState(load)
  const [editing, setEditing] = useState(false)
  const [visible, setVisible] = useState(true)
  const [offset, setOffset] = useState(0)
  const timers = useRef<{ hold?: number, tick?: number, long?: boolean }>({})

  // shown again whenever a terminal gets focus; lifted over an overlay keyboard
  useEffect(() => {
    const vv = window.visualViewport
    const onFocus = (e: Event) => { if ((e.target as HTMLElement)?.closest?.('.term-wrap')) setVisible(true) }
    const sync = () => {
      if (!vv) return
      const covered = window.innerHeight - vv.height - vv.offsetTop
      setOffset(covered > KEYBOARD_MIN ? Math.ceil(covered) : 0)
    }
    const stop = () => { clearTimeout(timers.current.hold); clearInterval(timers.current.tick) }
    document.addEventListener('focusin', onFocus)
    vv?.addEventListener('resize', sync)
    vv?.addEventListener('scroll', sync)
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
    return () => {
      document.removeEventListener('focusin', onFocus)
      vv?.removeEventListener('resize', sync)
      vv?.removeEventListener('scroll', sync)
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
      stop()
    }
  }, [])

  // the footer and terminals move up out of its way
  useEffect(() => {
    document.body.classList.toggle('shortcut-bar-on', visible)
    return () => document.body.classList.remove('shortcut-bar-on')
  }, [visible])

  if (!visible) return null

  // hold a key to repeat it, like a physical one
  function down (k: Key) {
    const tm = timers.current
    clearTimeout(tm.hold)
    clearInterval(tm.tick)
    tm.long = false
    tm.hold = window.setTimeout(() => {
      tm.long = true
      send(k)
      tm.tick = window.setInterval(() => send(k), 60)
    }, 400)
  }

  return (
    <div className='shortcut-bar' role='toolbar' style={offset ? { bottom: offset } : undefined} onMouseDown={e => e.preventDefault()}>
      <button type='button' className='shortcut-bar-btn' title={t('close')} onClick={() => setVisible(false)}><DownOutlined /></button>
      <button type='button' className='shortcut-bar-btn' title={t('edit')} onClick={() => setEditing(true)}><EditOutlined /></button>
      <div className='shortcut-bar-scroll'>
        {buttons.map((k, i) => (
          <button
            type='button' key={k.id + i} className='shortcut-bar-btn' data-key={k.id}
            onPointerDown={e => { if (e.button <= 0) down(k) }}
            onPointerMove={e => { if (Math.abs(e.movementX) + Math.abs(e.movementY) > 10) { clearTimeout(timers.current.hold); clearInterval(timers.current.tick) } }}
            onClick={() => { if (timers.current.long) timers.current.long = false; else send(k) }}
          >{k.label}
          </button>
        ))}
      </div>
      {editing && (
        <Edit
          active={buttons} onCancel={() => setEditing(false)}
          onSave={k => { setButtons(k); localStorage.setItem(LS_KEY, JSON.stringify(k)); setEditing(false) }}
        />
      )}
    </div>
  )
}

/**
 * Mounts the bar once a soft keyboard is seen: the visual viewport shrinks
 * after focusing a terminal, and either the layout viewport keeps its height
 * (overlay keyboard) or a touch just happened (resizing keyboard). A mouse
 * window resize is neither.
 */
export default function ShortcutBar () {
  const disabled = useStore(s => s.config.disableShortcutBar)
  const [seen, setSeen] = useState(false)
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv || disabled || seen) return
    let base = { h: vv.height, w: vv.width }
    let touchAt = 0
    const onFocus = (e: Event) => { if ((e.target as HTMLElement)?.closest?.('.term-wrap')) base = { h: vv.height, w: vv.width } }
    const onDown = (e: PointerEvent) => { if (e.pointerType === 'touch' || e.pointerType === 'pen') touchAt = Date.now() }
    const onResize = () => {
      if (Math.abs(vv.width - base.w) >= 20 || base.h - vv.height <= KEYBOARD_MIN) return
      const layoutShrunk = window.innerHeight < base.h - KEYBOARD_MIN
      if (!layoutShrunk || Date.now() - touchAt < 3000) setSeen(true)
    }
    document.addEventListener('focusin', onFocus)
    document.addEventListener('pointerdown', onDown)
    vv.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('focusin', onFocus)
      document.removeEventListener('pointerdown', onDown)
      vv.removeEventListener('resize', onResize)
    }
  }, [disabled, seen])
  // dev hook: there is no soft keyboard in a scripted check
  if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__showShortcutBar = () => setSeen(true)
  return seen && !disabled ? <Bar /> : null
}
