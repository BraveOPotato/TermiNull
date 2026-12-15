/**
 * Bookmarks and their folders (bookmark groups). Owns the two rules callers
 * used to re-derive:
 *
 * - membership: a bookmark is in exactly one folder (`group.bookmarkIds`);
 *   every move goes through placeBookmark (common/bookmark-groups.ts).
 * - folder defaults (common/inherit.ts): saving takes the values as the user
 *   sees them and stores fields equal to the folder's as null, so they stay
 *   linked; reading fills them back in (resolveBookmark).
 */
import { defaultBookmarkGroupId, noColor } from '../common/constants'
import { applyInherited, cleanDefaults, folderDefaults, parentDefaults, stripInherited } from '../common/inherit'
import { placeBookmark, removeGroup, rootGroups, subtree } from '../common/bookmark-groups'
import { t } from '../common/i18n'
import { uid } from '../common/uid'
import { addItem, delItems, editItem, updateItems } from './data'
import { get } from './index'
import type { Bookmark, BookmarkGroup } from '../types'

export { rootGroups }

export function ensureDefaultGroup () {
  const groups = get().bookmarkGroups
  if (groups.some(g => g.id === defaultBookmarkGroupId)) return
  const grouped = new Set(groups.flatMap(g => g.bookmarkIds))
  const def: BookmarkGroup = {
    id: defaultBookmarkGroupId,
    title: t(defaultBookmarkGroupId),
    bookmarkIds: get().bookmarks.filter(b => !grouped.has(b.id)).map(b => b.id),
    bookmarkGroupIds: [],
    color: noColor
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

/** what folder `gid` hands down to a bookmark in it */
export const inheritedFrom = (gid?: string) => folderDefaults(get().bookmarkGroups, gid)

/** a folder's defaults as its settings form shows them: its parents' values filled in */
export function folderFormValues (g: BookmarkGroup) {
  return applyInherited(g.defaults || {}, parentDefaults(get().bookmarkGroups, g.id))
}

/** ids of the bookmarks in a folder and its subfolders */
export function bookmarksUnder (gid: string): string[] {
  const groups = get().bookmarkGroups
  return subtree(groups, gid).flatMap(id => groups.find(g => g.id === id)!.bookmarkIds)
}

/** Move a bookmark into a folder, at `index` (end by default). */
export function moveBookmark (id: string, groupId: string, index = -1) {
  const groups = get().bookmarkGroups
  const target = groups.some(g => g.id === groupId) ? groupId : groups[0]?.id
  return updateItems('bookmarkGroups', placeBookmark(groups, id, target ?? null, index))
}

/**
 * Create or update a bookmark from the values the user sees (folder values
 * included), and put it in `groupId`.
 */
export async function saveBookmark (b: Bookmark, groupId = defaultBookmarkGroupId) {
  const stored = stripInherited(b, inheritedFrom(groupId))
  if (get().bookmarks.some(x => x.id === b.id)) await editItem('bookmarks', b.id, stored)
  else await addItem('bookmarks', stored)
  if (groupOfBookmark(b.id)?.id !== groupId) await moveBookmark(b.id, groupId)
}

export async function delBookmark (id: string) {
  await updateItems('bookmarkGroups', placeBookmark(get().bookmarkGroups, id, null))
  await delItems('bookmarks', [id])
}

/** Copy of a bookmark, next to it. */
export function duplicateBookmark (b: Bookmark, title: string) {
  return saveBookmark(resolveBookmark({ ...b, id: uid(), title }), groupOfBookmark(b.id)?.id)
}

export function addBookmarkGroup (title: string, parentId?: string) {
  const groups = get().bookmarkGroups
  const g: BookmarkGroup = { id: uid(), title, bookmarkIds: [], bookmarkGroupIds: [] }
  const parent = parentId ? groups.find(x => x.id === parentId) : undefined
  if (!parent) return addItem('bookmarkGroups', g)
  g.level = (parent.level || 1) + 1
  const withChild = { ...parent, bookmarkGroupIds: [...(parent.bookmarkGroupIds || []), g.id] }
  return updateItems('bookmarkGroups', [...groups.map(x => x === parent ? withChild : x), g])
}

/** Delete a folder and its subfolders; their bookmarks move to the default folder. */
export function delBookmarkGroup (id: string) {
  if (id === defaultBookmarkGroupId) return
  return updateItems('bookmarkGroups', removeGroup(get().bookmarkGroups, id, defaultBookmarkGroupId))
}

/**
 * Save a folder from its settings form: `values` as shown (parents' values
 * included). `applyToAll`: inheriting bookmarks below it drop their own value
 * of every field the folder sets, so they take the folder's.
 */
export async function saveFolder (gid: string, title: string, values: Partial<Bookmark>, applyToAll = false) {
  const defaults = cleanDefaults(stripInherited(values, parentDefaults(get().bookmarkGroups, gid)))
  await editItem('bookmarkGroups', gid, { title, defaults })
  if (!applyToAll) return
  // what the folder now hands down, its parents' values included
  const unset = Object.fromEntries(Object.keys(inheritedFrom(gid)).map(k => [k, null])) as Partial<Bookmark>
  for (const id of bookmarksUnder(gid)) {
    const b = get().bookmarks.find(x => x.id === id)
    if (b && b.inherit !== false) await editItem('bookmarks', id, unset)
  }
}
