/**
 * Persisted data: config + collections. Generic CRUD keeps every collection
 * behaving the same (electerm's store/item.js does the same thing).
 */
import { flushSync } from 'react-dom'
import { applyUiTheme, builtinThemes, defaultThemeId, itermThemes, loadItermThemes, withViewTransition } from '../common/themes'
import { maxHistory } from '../common/constants'
import defaultSetting from '../common/default-setting'
import { setLanguage } from '../common/i18n'
import { uid } from '../common/uid'
import * as api from '../api'
import { get, set, type State } from './index'
import type { Bookmark, Collection, Collections, Config, TerminalTheme } from '../types'
import { collectionNames } from './collections'
import { ensureDefaultGroup } from './bookmarks'

type Item<C extends Collection> = Collections[C][number]

function localJson<T> (key: string, dflt: T): T {
  try { return JSON.parse(localStorage.getItem(key) || '') ?? dflt } catch { return dflt }
}

export async function loadAll () {
  const [appInfo, saved, lists] = await Promise.all([
    api.appInfo(),
    api.configGet(),
    Promise.all(collectionNames.map(n => api.db.find(n)))
  ])
  const config = { ...defaultSetting, ...saved } as Config
  await Promise.all([setLanguage(config.language), config.theme?.startsWith('iterm:') && loadItermThemes()])
  const data = Object.fromEntries(collectionNames.map((n, i) => [n, lists[i]])) as unknown as Collections
  set({ appInfo, config, ...data, addressBookmarksLocal: localJson('local-addr-bookmark', []) })
  ensureDefaultGroup()
  applyUiTheme(currentTheme().uiThemeConfig)
  set({ ready: true })
}

// ---------- generic collections ----------

/**
 * Show `list` now, persist with `write`; a failed write puts the old list back
 * (unless something else changed the collection meanwhile) and rethrows.
 */
async function commit<C extends Collection> (c: C, list: Collections[C], write: () => Promise<void>) {
  const before = get()[c]
  set({ [c]: list } as Partial<State>)
  try {
    await write()
  } catch (e) {
    if (get()[c] === list) set({ [c]: before } as Partial<State>)
    throw e
  }
}

export function addItem<C extends Collection> (c: C, item: Item<C>, prepend = false) {
  const list = get()[c] as Item<C>[]
  return commit(c, (prepend ? [item, ...list] : [...list, item]) as Collections[C], () => api.db.upsert(c, [item]))
}

export function editItem<C extends Collection> (c: C, id: string, patch: Partial<Item<C>>) {
  const list = (get()[c] as Item<C>[]).map(x => x.id === id ? { ...x, ...patch } : x)
  return commit(c, list as Collections[C], () => api.db.update(c, id, patch))
}

export function delItems<C extends Collection> (c: C, ids: string[]) {
  const list = (get()[c] as Item<C>[]).filter(x => !ids.includes(x.id))
  return commit(c, list as Collections[C], () => api.db.remove(c, ids))
}

export function replaceItems<C extends Collection> (c: C, list: Item<C>[]) {
  return commit(c, list as Collections[C], () => api.db.replace(c, list))
}

/** Swap in a whole next list, writing only the items that changed (by identity) or went. */
export function updateItems<C extends Collection> (c: C, next: Item<C>[]) {
  const prev = get()[c] as Item<C>[]
  const old = new Set(prev)
  const changed = next.filter(x => !old.has(x))
  const kept = new Set(next.map(x => x.id))
  const gone = prev.filter(x => !kept.has(x.id)).map(x => x.id)
  return commit(c, next as Collections[C], async () => {
    if (changed.length) await api.db.upsert(c, changed)
    if (gone.length) await api.db.remove(c, gone)
  })
}

// ---------- config ----------

export async function updateConfig (patch: Partial<Config>) {
  // the new language's strings / theme pack must be there before anything re-renders with them
  if (patch.language) await setLanguage(patch.language)
  if (patch.theme?.startsWith('iterm:')) await loadItermThemes()
  const apply = () => {
    set({ config: { ...get().config, ...patch } })
    if (patch.theme) applyUiTheme(currentTheme().uiThemeConfig)
  }
  // a new theme is revealed with a view transition; React must commit inside it
  if (patch.theme && patch.theme !== get().config.theme && get().ready) withViewTransition(() => flushSync(apply))
  else apply()
  await api.configSave(patch)
}

// ---------- themes ----------

export function allThemes (): TerminalTheme[] {
  return [...builtinThemes, ...get().terminalThemes]
}

export function findTheme (id: string) {
  return allThemes().find(x => x.id === id) || itermThemes().find(x => x.id === id)
}

export function currentTheme (): TerminalTheme {
  return findTheme(get().config.theme) || builtinThemes[0]
}

export function setTheme (id: string) {
  return updateConfig({ theme: id })
}

export function delTheme (id: string) {
  if (get().config.theme === id) setTheme(defaultThemeId)
  return delItems('terminalThemes', [id])
}

// ---------- history ----------

/** Connection history: most recent first, deduped by connection target. */
export function addHistory (tab: Bookmark) {
  if (get().config.disableConnectionHistory || tab.type === 'local') return
  const { id: _id, ...rest } = tab
  const key = (b: Partial<Bookmark>) => [b.type, b.host, b.port, b.username, b.path].join('|')
  const old = get().history.filter(h => key(h.tab) === key(rest))
  const item = { id: uid(), time: Date.now(), tab: rest }
  const list = [item, ...get().history.filter(h => !old.includes(h))].slice(0, maxHistory)
  return replaceItems('history', list)
}
