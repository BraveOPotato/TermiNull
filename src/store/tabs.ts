/** Tabs and split layout. A tab's `batch` is the layout pane it lives in. */
import { paneCount, type LayoutName } from '../common/constants'
import { uid } from '../common/uid'
import { t } from '../common/i18n'
import { addHistory } from './data'
import { resolveBookmark } from './bookmarks'
import { get, set } from './index'
import type { Tab } from '../types'
import { sessions } from '../terminal/session'
import { sessionClose } from '../api'

export function maskHost (host = '') {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host)
    ? host.split('.').slice(0, 2).join('.') + '.*.*'
    : host.replace(/^.{3}/, '***')
}

/** electerm's createTitle: `title - user@host:port`, with type/hop/tunnel prefixes. */
export function tabTitle (src: Partial<Tab>) {
  // a saved bookmark may take some of these from its folder
  const tab = resolveBookmark(src)
  const { host, port, title, type, path, connectionHoppings, sshTunnels } = tab
  const username = tab.username || tab.user
  const { hideIP, onlyShowTitleInTab } = get().config
  const extra = host || path ? (path || `${username || ''}@${hideIP ? maskHost(host) : host}:${port}`) : tab.url || ''
  let f = title ? title + (extra && !onlyShowTitleInTab ? ` - ${extra}` : '') : extra
  if (connectionHoppings?.length) f = `[⋙]${f}`
  if (sshTunnels?.[0]?.sshTunnel && sshTunnels[0].sshTunnelRemoteHost) f = `[T]${f}`
  if (type && type !== 'ssh' && type !== 'local') f = `[${type}]${f}`
  return f || t(tab.type === 'local' || !tab.type ? 'localTerminal' : 'newTerminal')
}

let tabCount = 0

/** Open a tab from a bookmark (or a blank local shell). */
export function addTab (src: Partial<Tab> = { type: 'local' }, batch = get().currentBatch, index?: number) {
  const { id: srcId, ...rest } = resolveBookmark(src)
  const tab: Tab = {
    type: 'local',
    pane: 'terminal',
    ...rest,
    id: uid(),
    srcId,
    batch,
    status: 'processing',
    reloadCount: 0,
    tabCount: ++tabCount
  } as Tab
  const tabs = [...get().tabs]
  tabs.splice(index ?? tabs.length, 0, tab)
  set({ tabs })
  activate(tab.id)
  addHistory(tab)
  return tab
}

export function updateTab (id: string, patch: Partial<Tab>) {
  set({ tabs: get().tabs.map(x => x.id === id ? { ...x, ...patch } : x) })
}

export function activate (id: string) {
  const tab = get().tabs.find(x => x.id === id)
  if (!tab) return
  const activeTabIds = [...get().activeTabIds]
  activeTabIds[tab.batch] = id
  set({ activeTabIds, currentBatch: tab.batch })
}

export function activeTab (): Tab | undefined {
  const { tabs, activeTabIds, currentBatch } = get()
  return tabs.find(x => x.id === activeTabIds[currentBatch])
}

export function closeTabs (ids: string[]) {
  const { tabs, activeTabIds } = get()
  const rest = tabs.filter(x => !ids.includes(x.id))
  // terminals close their own sessions; an ftp tab has none
  tabs.filter(x => x.type === 'ftp' && ids.includes(x.id)).forEach(x => sessionClose(x.id).catch(() => {}))
  // per pane, pick the neighbour of a closed active tab
  const next = activeTabIds.map((aid, batch) => {
    if (!ids.includes(aid)) return aid
    const inBatch = tabs.filter(x => x.batch === batch)
    const i = inBatch.findIndex(x => x.id === aid)
    const left = inBatch.slice(0, i).reverse().find(x => !ids.includes(x.id))
    const right = inBatch.slice(i + 1).find(x => !ids.includes(x.id))
    return (right || left)?.id || ''
  })
  set({ tabs: rest, activeTabIds: next })
}

export const closeTab = (id: string) => closeTabs([id])

export function closeOtherTabs (id: string) {
  const tab = get().tabs.find(x => x.id === id)
  closeTabs(get().tabs.filter(x => x.id !== id && x.batch === tab?.batch).map(x => x.id))
}

export function closeTabsRight (id: string) {
  const tab = get().tabs.find(x => x.id === id)
  const same = get().tabs.filter(x => x.batch === tab?.batch)
  closeTabs(same.slice(same.findIndex(x => x.id === id) + 1).map(x => x.id))
}

/** A copy after the tab; `sameConnection`: a second shell on its ssh connection. */
export function duplicateTab (id: string, sameConnection = false) {
  const tabs = get().tabs
  const i = tabs.findIndex(x => x.id === id)
  if (i < 0) return
  const { id: _, status: _s, reloadCount: _r, pane: _p, tabCount: _c, keepaliveEnabled: _k, ...src } = tabs[i]
  addTab({ ...src, id: src.srcId, shareFrom: sameConnection ? id : undefined, reloadState: sameConnection ? undefined : captureReload(tabs[i]) }, tabs[i].batch, i + 1)
}

const restorable = new Set(['ssh', 'local', 'telnet', 'serial'])

/** the screen and cwd to carry into a reloaded / duplicated tab (restoreTerminalSessionOnReload) */
function captureReload (tab: Tab) {
  if (!get().config.restoreTerminalSessionOnReload || !restorable.has(tab.type)) return undefined
  return sessions.get(tab.id)?.reloadState()
}

export function reloadTab (id: string) {
  const tab = get().tabs.find(x => x.id === id)
  if (tab) updateTab(id, { reloadCount: tab.reloadCount + 1, status: 'processing', reloadState: captureReload(tab) })
}

export function reloadAll () {
  get().tabs.forEach((x, i) => setTimeout(() => reloadTab(x.id), i * 100))
}

export const pinTab = (id: string, isPinned: boolean) => updateTab(id, { isPinned })

/** Copy a tab into the next pane, going to two columns from a single pane. */
export function cloneToNextLayout (id: string) {
  const tab = get().tabs.find(x => x.id === id)
  if (!tab) return
  if (get().layout === 'c1') setLayout('c2')
  const { id: _, status: _s, reloadCount: _r, pane: _p, tabCount: _c, ...src } = tab
  addTab({ ...src, id: src.srcId, reloadState: captureReload(tab) }, (tab.batch + 1) % Math.max(2, paneCount(get().layout)))
}

/** Move `id` before/after `targetId` (may change pane). */
export function moveTab (id: string, targetId: string, after: boolean) {
  const tabs = [...get().tabs]
  const from = tabs.findIndex(x => x.id === id)
  const target = tabs.find(x => x.id === targetId)
  if (from < 0 || !target || id === targetId) return
  const [tab] = tabs.splice(from, 1)
  const to = tabs.findIndex(x => x.id === targetId) + (after ? 1 : 0)
  tabs.splice(to, 0, { ...tab, batch: target.batch })
  set({ tabs })
  fixActive()
  activate(id)
}

export function moveTabToBatch (id: string, batch: number) {
  set({ tabs: get().tabs.map(x => x.id === id ? { ...x, batch } : x) })
  fixActive()
  activate(id)
}

/** Make sure each pane's active tab still lives in that pane. */
function fixActive () {
  const { tabs, activeTabIds } = get()
  const n = paneCount(get().layout)
  const next = Array.from({ length: n }, (_, b) => {
    const cur = tabs.find(x => x.id === activeTabIds[b])
    return cur?.batch === b ? cur.id : tabs.find(x => x.batch === b)?.id || ''
  })
  set({ activeTabIds: next })
}

export function setLayout (layout: LayoutName) {
  const n = paneCount(layout)
  const prev = paneCount(get().layout)
  localStorage.setItem('layout', layout)
  let tabs = get().tabs.map(x => x.batch >= n ? { ...x, batch: n - 1 } : x)
  // electerm autoDistributeTabsWhenLayoutChange: leaving the single pane hands
  // tabs out in contiguous, even chunks: [A B C D E] -> [A B] [C D] [E]
  if (get().config.autoDistributeTabsWhenLayoutChange && prev === 1 && n > 1 && tabs.length > 1) {
    const base = Math.floor(tabs.length / n)
    const extra = tabs.length % n
    const batches = Array.from({ length: n }, (_, p) => Array(base + (p < extra ? 1 : 0)).fill(p)).flat()
    tabs = tabs.map((x, i) => ({ ...x, batch: batches[i] }))
  }
  const active = tabs.find(x => x.id === get().activeTabIds[get().currentBatch])
  set({ layout, tabs, currentBatch: active ? active.batch : Math.min(get().currentBatch, n - 1) })
  fixActive()
  if (active) activate(active.id)
}

/** Ctrl+Tab style cycling within the focused pane. */
export function cycleTab (step: 1 | -1) {
  const { tabs, currentBatch, activeTabIds } = get()
  const same = tabs.filter(x => x.batch === currentBatch)
  if (!same.length) return
  const i = same.findIndex(x => x.id === activeTabIds[currentBatch])
  activate(same[(i + step + same.length) % same.length].id)
}
