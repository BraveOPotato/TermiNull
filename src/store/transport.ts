/** Bookmark import/export (electerm's JSON shape) and ~/.ssh/config import. */
import { open, save } from '@tauri-apps/plugin-dialog'
import * as api from '../api'
import { uid } from '../common/uid'
import { parseQuickConnect } from '../common/quick-connect'
import { addItem, editItem, saveBookmark } from './data'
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
  set({ bookmarks: [...merged.values()] })
  await api.db.upsert('bookmarks', bookmarks)
  for (const g of data.bookmarkGroups || []) {
    const cur = get().bookmarkGroups.find(x => x.id === g.id)
    if (!cur) {
      await addItem('bookmarkGroups', g)
      continue
    }
    await editItem('bookmarkGroups', g.id, {
      bookmarkIds: [...new Set([...cur.bookmarkIds, ...g.bookmarkIds])],
      bookmarkGroupIds: [...new Set([...(cur.bookmarkGroupIds || []), ...(g.bookmarkGroupIds || [])])]
    })
  }
  // anything still ungrouped lands in the default group
  const grouped = new Set(get().bookmarkGroups.flatMap(g => g.bookmarkIds))
  const loose = bookmarks.filter(b => !grouped.has(b.id)).map(b => b.id)
  const def = get().bookmarkGroups.find(g => g.id === defaultBookmarkGroupId)
  if (loose.length && def) await editItem('bookmarkGroups', def.id, { bookmarkIds: [...def.bookmarkIds, ...loose] })
  return bookmarks.length
}

const jsonFilter = [{ name: 'JSON', extensions: ['json'] }]

/** electerm's quick command export: a plain JSON array. */
export async function exportQuickCommands () {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')
  const path = await save({ defaultPath: `electerm-quickCommands-${stamp}.json`, filters: jsonFilter })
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
