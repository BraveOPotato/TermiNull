/**
 * Keyboard shortcuts (electerm shortcuts-defaults.js, shortcut-utils.js,
 * terminal-key-combo.js). Combos look like `ctrl+shift+c`, `alt+↑`, `ctrl+▲`
 * (wheel up); a value may list alternatives: `ctrl+l,ctrl+shift+l`.
 * User bindings live in `config.shortcuts` keyed `<name>_shortcut` (or
 * `_shortcutMac`), the same shape electerm saves and syncs.
 */
import { get, set } from '../store'
import { updateConfig } from '../store/data'
import { activate, activeTab, addTab, cloneToNextLayout, closeTab, cycleTab, duplicateTab, reloadAll, reloadTab, updateTab } from '../store/tabs'
import { currentQuickCommands, runQuickCommandItem, stopQuickCommand } from '../store/quick-commands'
import { openBookmarkForm } from '../components/setting/open'
import { isMac } from './constants'
import { alternatives, eventCombo, fromAccelerator, matches } from './key-combo.ts'

export { alternatives, eventCombo, matches }

export interface ShortcutDef<N extends string = string> {
  name: N
  shortcut: string
  shortcutMac: string
  /** shown, never rebound (clipboard keys) */
  readonly?: boolean
  label?: string
  /** app-level action; terminal_* ones are handled by the terminal */
  run?: () => void
}

const zoom = (z: number) => updateConfig({ zoom: Math.min(8, Math.max(0.5, Math.round(z * 10) / 10)) })
const withTab = (fn: (id: string) => void) => () => { const t = activeTab(); if (t) fn(t.id) }
const def = <N extends string>(name: N, shortcut: string, shortcutMac: string, extra: Partial<Omit<ShortcutDef, 'name'>> = {}): ShortcutDef<N> =>
  ({ name, shortcut, shortcutMac, ...extra })

export const openQuickConnectEvent = 'open-quick-connect'

export const shortcutDefs = [
  def('app_closeCurrentTab', 'alt+w', 'alt+w', { run: withTab(closeTab) }),
  def('app_reloadCurrentTab', 'alt+r', 'alt+r', { run: withTab(reloadTab) }),
  def('app_reloadAll', 'alt+y', 'alt+y', { run: reloadAll }),
  def('app_cloneToNextLayout', 'alt+/', 'alt+/', { run: withTab(cloneToNextLayout) }),
  def('app_duplicateTab', 'alt+c', 'alt+c', { run: withTab(duplicateTab) }),
  def('app_stopQuickCommand', '', '', { run: () => stopQuickCommand() }),
  def('app_openBookmarks', 'ctrl+shift+b', 'meta+shift+b', {
    label: 'toggleBookmarks',
    run: () => set({ openedSideBar: get().openedSideBar === 'bookmarks' ? '' : 'bookmarks' })
  }),
  def('app_newBookmark', 'ctrl+n', 'meta+n', { run: () => openBookmarkForm() }),
  def('app_newTab', 'alt+q', 'alt+q', { run: () => addTab() }),
  def('app_quickConnect', 'alt+shift+q', 'alt+shift+q', {
    run: () => window.dispatchEvent(new Event(openQuickConnectEvent))
  }),
  def('app_toggleAddBtn', 'alt+n', 'alt+n', { run: () => document.querySelectorAll<HTMLElement>('.tabs-add-btn')[get().currentBatch]?.click() }),
  def('app_togglefullscreen', 'alt+f', 'alt+f', { run: () => set({ fullscreen: !get().fullscreen }) }),
  def('app_zoomin', 'ctrl+=', 'meta+=', { run: () => zoom(get().config.zoom + 0.1) }),
  def('app_zoomout', 'ctrl+-', 'meta+-', { run: () => zoom(get().config.zoom - 0.1) }),
  def('app_zoomReset', 'ctrl+0', 'meta+0', { label: 'resetzoom', run: () => zoom(1) }),
  def('app_prevTab', 'ctrl+shift+tab', 'ctrl+shift+tab', { run: () => cycleTab(-1) }),
  def('app_nextTab', 'ctrl+tab', 'ctrl+tab', { run: () => cycleTab(1) }),
  def('terminal_clear', 'ctrl+l,ctrl+shift+l', 'meta+l'),
  def('terminal_copy', 'ctrl+shift+c', 'meta+c', { readonly: true }),
  def('terminal_paste', 'ctrl+shift+v', 'meta+v', { readonly: true }),
  def('terminal_search', 'ctrl+f', 'meta+f'),
  def('terminal_pasteSelected', 'alt+insert', 'alt+insert'),
  def('terminal_showNormalBuffer', 'ctrl+↑', 'meta+↑'),
  def('terminal_zoominTerminal', 'ctrl+▲', 'meta+▲', { label: 'zoomin' }),
  def('terminal_zoomoutTerminal', 'ctrl+▼', 'meta+▼', { label: 'zoomout' }),
  def('terminal_syncSftpPath', 'alt+shift+f11', 'alt+shift+f11', {
    label: 'sftpPathFollowSsh',
    run: withTab(id => updateTab(id, { sftpPathFollowSsh: !get().tabs.find(x => x.id === id)?.sftpPathFollowSsh }))
  }),
  def('app_switchToTab', 'alt+1-9', 'alt+1-9', { label: 'tabNumber' })
]

export type ShortcutName = typeof shortcutDefs[number]['name']

export const platformKey = isMac ? 'shortcutMac' : 'shortcut'
export const bindingName = (d: ShortcutDef) => `${d.name}_${platformKey}`

/** Effective combo: the user's binding, else the default (an empty binding falls back too, like electerm). */
export function shortcutValue (d: ShortcutDef, shortcuts = get().config.shortcuts): string {
  return (!d.readonly && shortcuts?.[bindingName(d)]) || d[platformKey]
}

/** For the terminal: does this event trigger the named terminal_* shortcut? */
export function isShortcut (name: ShortcutName, e: KeyboardEvent | WheelEvent) {
  const d = shortcutDefs.find(x => x.name === name)
  return !!d && matches(eventCombo(e), shortcutValue(d))
}

/** The combo to show next to a menu item: the first one bound. */
export function shortcutLabel (name: ShortcutName) {
  const d = shortcutDefs.find(x => x.name === name)
  return d ? alternatives(shortcutValue(d))[0] ?? '' : ''
}

/** Is any combo of `value` already bound elsewhere? `own` is the binding / quick command id being edited. */
export function isShortcutTaken (value: string, own: { binding?: string, commandId?: string, shortcuts?: Record<string, string> } = {}) {
  const combos = alternatives(value)
  const overlaps = (other?: string) => combos.some(c => matches(c, other))
  const { quickCommands, tabs, bookmarks, config } = get()
  return (own.binding !== 'hotkey' && overlaps(fromAccelerator(config.hotkey, isMac))) ||
    shortcutDefs.some(d => bindingName(d) !== own.binding && overlaps(shortcutValue(d, own.shortcuts))) ||
    quickCommands.some(q => q.id !== own.commandId && overlaps(q.shortcut)) ||
    [...tabs, ...bookmarks].some(b => b.quickCommands?.some(q => overlaps(q.shortcut)))
}

// ---------- dispatch ----------

function switchToTab (combo: string, value: string) {
  const i = alternatives(value).indexOf(combo)
  const { tabs, currentBatch } = get()
  const tab = tabs.filter(x => x.batch === currentBatch)[i]
  if (tab) activate(tab.id)
}

/** Capture-phase keydown: app shortcuts, then quick command shortcuts. Terminal ones are left to the terminal. */
export function handleShortcut (e: KeyboardEvent) {
  if (get().setting.open || (e.target as Element)?.closest?.('.shortcut-input')) return
  const combo = eventCombo(e)
  if (!combo) return
  const hit = shortcutDefs.find(d => !d.readonly && matches(combo, shortcutValue(d)))
  let run: (() => void) | undefined
  if (hit?.name === 'app_switchToTab') run = () => switchToTab(combo, shortcutValue(hit))
  else if (hit) run = hit.run
  else {
    const qm = currentQuickCommands(get().quickCommands, activeTab()).find(q => matches(combo, q.shortcut))
    if (qm) run = () => runQuickCommandItem(qm.id)
  }
  if (!run) return
  e.preventDefault()
  e.stopPropagation()
  run()
}
