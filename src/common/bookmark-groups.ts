/**
 * Pure folder-tree edits: they take the groups and return the next groups
 * (store/bookmarks.ts writes them). A bookmark is in exactly one group, listed
 * in that group's `bookmarkIds`.
 */
import type { BookmarkGroup } from '../types'

/**
 * Put bookmark `id` into `groupId` at `index` (end by default), out of every
 * other group. `groupId` null removes it from all of them. Unchanged groups
 * keep their identity, so the caller can write only what changed.
 */
export function placeBookmark (groups: BookmarkGroup[], id: string, groupId: string | null, index = -1): BookmarkGroup[] {
  return groups.map(g => {
    const has = g.bookmarkIds.includes(id)
    if (g.id !== groupId) return has ? { ...g, bookmarkIds: g.bookmarkIds.filter(x => x !== id) } : g
    const ids = g.bookmarkIds.filter(x => x !== id)
    const at = index < 0 || index > ids.length ? ids.length : index
    if (has && g.bookmarkIds.indexOf(id) === at && ids.length === g.bookmarkIds.length - 1) return g
    ids.splice(at, 0, id)
    return { ...g, bookmarkIds: ids }
  })
}

/** a group and every group below it (ids), guarded against cycles */
export function subtree (groups: BookmarkGroup[], gid: string): string[] {
  const out: string[] = []
  const visit = (id: string) => {
    const g = groups.find(x => x.id === id)
    if (!g || out.includes(id)) return
    out.push(id)
    g.bookmarkGroupIds?.forEach(visit)
  }
  visit(gid)
  return out
}

/** Delete folder `gid` and its subfolders; their bookmarks go to `intoId`. */
export function removeGroup (groups: BookmarkGroup[], gid: string, intoId: string): BookmarkGroup[] {
  const gone = new Set(subtree(groups, gid))
  if (gone.has(intoId)) return groups
  const orphans = groups.filter(g => gone.has(g.id)).flatMap(g => g.bookmarkIds)
  return groups.filter(g => !gone.has(g.id)).map(g => {
    const subs = g.bookmarkGroupIds?.filter(x => !gone.has(x))
    const into = g.id === intoId && orphans.length
    if (!into && subs?.length === g.bookmarkGroupIds?.length) return g
    return { ...g, bookmarkGroupIds: subs || [], ...(into ? { bookmarkIds: [...g.bookmarkIds, ...orphans] } : {}) }
  })
}

/** Top-level groups = groups that are nobody's child. */
export function rootGroups (groups: BookmarkGroup[]) {
  const children = new Set(groups.flatMap(g => g.bookmarkGroupIds || []))
  return groups.filter(g => !children.has(g.id))
}

/** Move onto a folder (0), or beside it (-1 before, 1 after). */
export function moveBookmarkGroup (groups: BookmarkGroup[], id: string, targetId: string, position = 0): BookmarkGroup[] | null {
  const byId = new Map(groups.map(g => [g.id, g]))
  if (!byId.has(id) || !byId.has(targetId) || id === targetId) return null
  const descendants = new Set<string>()
  const visit = (gid: string) => {
    if (descendants.has(gid)) return
    descendants.add(gid)
    byId.get(gid)?.bookmarkGroupIds?.forEach(visit)
  }
  visit(id)
  if (descendants.has(targetId)) return null

  const parent = position === 0
    ? byId.get(targetId)
    : groups.find(g => g.bookmarkGroupIds?.includes(targetId))
  if (parent && descendants.has(parent.id)) return null
  const next = groups.map(g => ({ ...g, bookmarkGroupIds: (g.bookmarkGroupIds || []).filter(child => child !== id) }))
  if (parent) {
    const children = next.find(g => g.id === parent.id)!.bookmarkGroupIds
    const index = position === 0 ? 0 : children.indexOf(targetId) + (position > 0 ? 1 : 0)
    children.splice(index, 0, id)
  } else {
    const index = next.findIndex(g => g.id === id)
    const [moved] = next.splice(index, 1)
    next.splice(next.findIndex(g => g.id === targetId) + (position > 0 ? 1 : 0), 0, moved)
  }

  let level = 1
  let ancestor = parent
  const seen = new Set<string>()
  while (ancestor && !seen.has(ancestor.id)) {
    seen.add(ancestor.id)
    level++
    const ancestorId = ancestor.id
    ancestor = groups.find(g => g.bookmarkGroupIds?.includes(ancestorId))
  }
  const updateLevels = (gid: string, depth: number) => {
    const g = next.find(g => g.id === gid)
    if (!g || !descendants.delete(gid)) return
    g.level = depth
    g.bookmarkGroupIds.forEach(child => updateLevels(child, depth + 1))
  }
  updateLevels(id, level)
  return next
}
