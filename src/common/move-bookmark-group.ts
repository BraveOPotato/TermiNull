import type { BookmarkGroup } from '../types'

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
