/**
 * Persisted data: config + collections. Generic CRUD keeps every collection
 * behaving the same (electerm's store/item.js does the same thing).
 */
import { flushSync } from 'react-dom'
import { applyUiTheme, builtinThemes, defaultThemeId, itermThemes, loadItermThemes, withViewTransition } from '../common/themes'
import { defaultBookmarkGroupId, maxHistory } from '../common/constants'
import { applyInherited, folderDefaults } from '../common/inherit'
import defaultSetting from '../common/default-setting'
import { setLanguage, t } from '../common/i18n'
import { uid } from '../common/uid'
import * as api from '../api'
import { get, set, type State } from './index'
import type { Bookmark, BookmarkGroup, Collection, Config, TerminalTheme } from '../types'

type Coll = Extract<Collection, keyof State>
type Item<C extends Coll> = State[C][number]

function localJson<T> (key: string, dflt: T): T {
  try { return JSON.parse(localStorage.getItem(key) || '') ?? dflt } catch { return dflt }
}

export async function loadAll () {
  const [appInfo, saved, bookmarks, bookmarkGroups, terminalThemes, quickCommands, profiles, history, terminalCommandHistory, triggers, workspaces, addressBookmarks, transferHistory] = await Promise.all([
    api.appInfo(),
    api.configGet(),
    api.db.find<State['bookmarks'][number]>('bookmarks'),
    api.db.find<State['bookmarkGroups'][number]>('bookmarkGroups'),
    api.db.find<State['terminalThemes'][number]>('terminalThemes'),
    api.db.find<State['quickCommands'][number]>('quickCommands'),
    api.db.find<State['profiles'][number]>('profiles'),
    api.db.find<State['history'][number]>('history'),
    api.db.find<State['terminalCommandHistory'][number]>('terminalCommandHistory'),
    api.db.find<State['triggers'][number]>('triggers'),
    api.db.find<State['workspaces'][number]>('workspaces'),
    api.db.find<State['addressBookmarks'][number]>('addressBookmarks'),
    api.db.find<State['transferHistory'][number]>('transferHistory')
  ])
  const config = { ...defaultSetting, ...saved } as Config
  await Promise.all([setLanguage(config.language), config.theme?.startsWith('iterm:') && loadItermThemes()])
  set({ appInfo, config, bookmarks, bookmarkGroups, terminalThemes, quickCommands, profiles, history, terminalCommandHistory, triggers, workspaces, addressBookmarks, transferHistory, addressBookmarksLocal: localJson('local-addr-bookmark', []) })
  ensureDefaultGroup()
  applyUiTheme(currentTheme().uiThemeConfig)
  set({ ready: true })
}

// ---------- generic collections ----------

export function addItem<C extends Coll> (c: C, item: Item<C>, prepend = false) {
  const list = get()[c] as Item<C>[]
  set({ [c]: prepend ? [item, ...list] : [...list, item] } as Partial<State>)
  return api.db.upsert(c, [item])
}

export function editItem<C extends Coll> (c: C, id: string, patch: Partial<Item<C>>) {
  const list = (get()[c] as Item<C>[]).map(x => x.id === id ? { ...x, ...patch } : x)
  set({ [c]: list } as Partial<State>)
  return api.db.update(c, id, patch)
}

export function delItems<C extends Coll> (c: C, ids: string[]) {
  const list = (get()[c] as Item<C>[]).filter(x => !ids.includes(x.id))
  set({ [c]: list } as Partial<State>)
  return api.db.remove(c, ids)
}

export function replaceItems<C extends Coll> (c: C, list: Item<C>[]) {
  set({ [c]: list } as Partial<State>)
  return api.db.replace(c, list)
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

// ---------- bookmarks & groups ----------

export function ensureDefaultGroup () {
  const groups = get().bookmarkGroups
  if (groups.some(g => g.id === defaultBookmarkGroupId)) return
  const grouped = new Set(groups.flatMap(g => g.bookmarkIds))
  const def: BookmarkGroup = {
    id: defaultBookmarkGroupId,
    title: t(defaultBookmarkGroupId),
    bookmarkIds: get().bookmarks.filter(b => !grouped.has(b.id)).map(b => b.id),
    bookmarkGroupIds: [],
    color: '#0088cc'
  }
  addItem('bookmarkGroups', def, true)
}

export function groupOfBookmark (id: string) {
  return get().bookmarkGroups.find(g => g.bookmarkIds.includes(id))
}

/** a saved bookmark with its folders' defaults filled in; anything else as is */
export function resolveBookmark<T extends Partial<Bookmark>> (b: T): T {
  const g = b.id ? groupOfBookmark(b.id) : undefined
  return g ? applyInherited(b, folderDefaults(get().bookmarkGroups, g.id)) : b
}

/** ids of the bookmarks in a folder and its subfolders */
export function bookmarksUnder (gid: string): string[] {
  const groups = get().bookmarkGroups
  const g = groups.find(x => x.id === gid)
  return g ? [...g.bookmarkIds, ...(g.bookmarkGroupIds || []).flatMap(bookmarksUnder)] : []
}

/**
 * Save a folder's defaults. `applyToAll`: inheriting bookmarks below it drop their
 * own value of every field the folder sets, so they take the folder's.
 */
export async function saveFolder (gid: string, patch: Partial<BookmarkGroup>, applyToAll = false) {
  await editItem('bookmarkGroups', gid, patch)
  if (!applyToAll) return
  // what the folder now hands down, its parents' values included
  const keys = Object.keys(folderDefaults(get().bookmarkGroups, gid))
  for (const id of bookmarksUnder(gid)) {
    const b = get().bookmarks.find(x => x.id === id)
    if (!b || b.inherit === false) continue
    await editItem('bookmarks', id, Object.fromEntries(keys.map(k => [k, null])) as Partial<Bookmark>)
  }
}

/** Create or update a bookmark and keep it in exactly one group. */
export async function saveBookmark (b: Bookmark, groupId = defaultBookmarkGroupId) {
  const exists = get().bookmarks.some(x => x.id === b.id)
  if (exists) await editItem('bookmarks', b.id, b)
  else await addItem('bookmarks', b)
  const current = groupOfBookmark(b.id)
  if (current?.id === groupId) return
  if (current) await editItem('bookmarkGroups', current.id, { bookmarkIds: current.bookmarkIds.filter(x => x !== b.id) })
  const target = get().bookmarkGroups.find(g => g.id === groupId) || get().bookmarkGroups[0]
  await editItem('bookmarkGroups', target.id, { bookmarkIds: [...target.bookmarkIds, b.id] })
}

export async function delBookmark (id: string) {
  const g = groupOfBookmark(id)
  if (g) await editItem('bookmarkGroups', g.id, { bookmarkIds: g.bookmarkIds.filter(x => x !== id) })
  await delItems('bookmarks', [id])
}

export function addBookmarkGroup (title: string, parentId?: string) {
  const g: BookmarkGroup = { id: uid(), title, bookmarkIds: [], bookmarkGroupIds: [] }
  const parent = parentId && get().bookmarkGroups.find(x => x.id === parentId)
  if (parent) {
    g.level = (parent.level || 1) + 1
    editItem('bookmarkGroups', parent.id, { bookmarkGroupIds: [...(parent.bookmarkGroupIds || []), g.id] })
  }
  return addItem('bookmarkGroups', g)
}

/** Delete a group; its bookmarks move to the default group. */
export async function delBookmarkGroup (id: string) {
  if (id === defaultBookmarkGroupId) return
  const groups = get().bookmarkGroups
  const g = groups.find(x => x.id === id)
  if (!g) return
  for (const sub of g.bookmarkGroupIds || []) await delBookmarkGroup(sub)
  const def = get().bookmarkGroups.find(x => x.id === defaultBookmarkGroupId)!
  await editItem('bookmarkGroups', def.id, { bookmarkIds: [...def.bookmarkIds, ...g.bookmarkIds] })
  for (const p of get().bookmarkGroups.filter(x => x.bookmarkGroupIds?.includes(id))) {
    await editItem('bookmarkGroups', p.id, { bookmarkGroupIds: p.bookmarkGroupIds!.filter(x => x !== id) })
  }
  await delItems('bookmarkGroups', [id])
}

/** Top-level groups = groups that are nobody's child. */
export function rootGroups (groups: BookmarkGroup[]) {
  const children = new Set(groups.flatMap(g => g.bookmarkGroupIds || []))
  return groups.filter(g => !children.has(g.id))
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
