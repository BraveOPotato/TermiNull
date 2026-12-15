/** Bookmark import/export (electerm's JSON shape) and ~/.ssh/config import. */
import { open, save } from '@tauri-apps/plugin-dialog'
import * as api from '../api'
import { uid } from '../common/uid'
import { parseQuickConnect } from '../common/quick-connect'
import { addItem, updateItems } from './data'
import { placeBookmark } from '../common/bookmark-groups'
import { saveBookmark } from './bookmarks'
import { get, set } from './index'
import { defaultBookmarkGroupId } from '../common/constants'
import type { Bookmark, BookmarkGroup, Hop, QuickCommand } from '../types'

export async function exportBookmarks () {
  const path = await save({ defaultPath: 'bookmarks.json', filters: [{ name: 'JSON', extensions: ['json'] }] })
  if (!path) return false
  const { bookmarks, bookmarkGroups } = get()
  await api.fs.writeText('local', path, JSON.stringify({ bookmarks, bookmarkGroups }, null, 2))
  return true
}

/** Merge an export file: same ids are replaced, groups union their members. */
export async function importBookmarks () {
  const path = await open({ multiple: false, filters: [{ name: 'JSON', extensions: ['json'] }] })
  if (typeof path !== 'string') return 0
  const data = JSON.parse(await api.fs.readText('local', path)) as { bookmarks?: Bookmark[], bookmarkGroups?: BookmarkGroup[] }
  const bookmarks = (data.bookmarks || []).filter(b => b?.id).map(b => ({ ...b, type: b.type || 'ssh' }))
  const merged = new Map(get().bookmarks.map(b => [b.id, b]))
  bookmarks.forEach(b => merged.set(b.id, b))
  await updateItems('bookmarks', [...merged.values()])
  // imported folders are merged into ours; a bookmark an imported folder lists moves there
  const imported = (data.bookmarkGroups || []).filter(g => g?.id)
  const claimed = new Map(imported.flatMap(g => (g.bookmarkIds || []).map(id => [id, g.id] as const)))
  let groups = get().bookmarkGroups
  for (const g of imported) {
    const cur = groups.find(x => x.id === g.id)
    groups = !cur
      ? [...groups, { ...g, bookmarkIds: g.bookmarkIds || [] }]
      : groups.map(x => x !== cur ? x : {
        ...cur,
        bookmarkIds: [...new Set([...cur.bookmarkIds, ...(g.bookmarkIds || [])])],
        bookmarkGroupIds: [...new Set([...(cur.bookmarkGroupIds || []), ...(g.bookmarkGroupIds || [])])]
      })
  }
  groups = groups.map(x => {
    const ids = x.bookmarkIds.filter(id => (claimed.get(id) ?? x.id) === x.id)
    return ids.length === x.bookmarkIds.length ? x : { ...x, bookmarkIds: ids }
  })
  // anything still ungrouped lands in the default folder
  const grouped = new Set(groups.flatMap(g => g.bookmarkIds))
  for (const b of bookmarks) if (!grouped.has(b.id)) groups = placeBookmark(groups, b.id, defaultBookmarkGroupId)
  await updateItems('bookmarkGroups', groups)
  return bookmarks.length
}

const jsonFilter = [{ name: 'JSON', extensions: ['json'] }]

/** electerm's quick command export: a plain JSON array. */
export async function exportQuickCommands () {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')
  const path = await save({ defaultPath: `terminull-quickCommands-${stamp}.json`, filters: jsonFilter })
  if (!path) return false
  await api.fs.writeText('local', path, JSON.stringify(get().quickCommands, null, 2))
  return true
}

/** Adds the commands whose id is new; returns how many. */
export async function importQuickCommands () {
  const path = await open({ multiple: false, filters: jsonFilter })
  if (typeof path !== 'string') return 0
  const data = JSON.parse(await api.fs.readText('local', path)) as QuickCommand[]
  if (!Array.isArray(data)) throw new Error('not a quick command list')
  const have = new Set(get().quickCommands.map(q => q.id))
  const fresh = data.filter(q => q && typeof q.name === 'string').map(q => ({ ...q, id: q.id || uid() })).filter(q => !have.has(q.id))
  if (!fresh.length) return 0
  await api.db.upsert('quickCommands', fresh)
  set({ quickCommands: [...get().quickCommands, ...fresh] })
  return fresh.length
}

const sshConfigGroupId = 'ssh-config'

/** Add every ~/.ssh/config host that isn't a bookmark yet. Returns the count. */
export async function importSshConfig () {
  const hosts = await api.sshConfigHosts()
  const key = (b: Partial<Bookmark>) => `${b.host}|${b.port || 22}|${b.username || ''}`
  const existing = new Set(get().bookmarks.map(key))
  const fresh = hosts.filter(h => !existing.has(key(h)))
  if (!fresh.length) return 0
  if (!get().bookmarkGroups.some(g => g.id === sshConfigGroupId)) {
    await addItem('bookmarkGroups', { id: sshConfigGroupId, title: 'ssh config', bookmarkIds: [], bookmarkGroupIds: [] })
  }
  for (const h of fresh) {
    const privateKey = h.identityFile ? await api.fs.readText('local', h.identityFile).catch(() => '') : ''
    const connectionHoppings: Hop[] = h.proxyJump
      ? h.proxyJump.split(',').map(j => parseQuickConnect(j)).filter(Boolean).map(j => ({ host: j!.host!, port: j!.port || 22, username: j!.username }))
      : []
    await saveBookmark({
      id: uid(),
      type: 'ssh',
      title: h.title,
      host: h.host,
      port: h.port,
      username: h.username,
      authType: privateKey ? 'privateKey' : 'password',
      privateKey,
      enableSftp: true,
      useSshAgent: true,
      connectionHoppings
    }, sshConfigGroupId)
  }
  return fresh.length
}
