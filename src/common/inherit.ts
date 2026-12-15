/**
 * Folder inheritance: a bookmark group can hold `defaults` (any bookmark
 * field). A bookmark with `inherit` on (the default) connects with its own
 * values over those of its folders, nearer folders winning. A bookmark stores
 * `null` for a field it takes from its folder, so editing the folder later
 * still reaches it.
 */
import type { Bookmark, BookmarkGroup } from '../types'

type Fields = Record<string, unknown>

/** never handed down; a folder's `type` only pre-selects the type of new bookmarks */
const notInherited = new Set(['id', 'type', 'inherit'])

export const isUnset = (v: unknown) => v == null || v === '' || (Array.isArray(v) && !v.length)
export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** a group and its ancestors, root first */
export function groupChain (groups: BookmarkGroup[], gid?: string) {
  const chain: BookmarkGroup[] = []
  let g = groups.find(x => x.id === gid)
  while (g && !chain.includes(g)) {
    chain.unshift(g)
    const id = g.id
    g = groups.find(x => x.bookmarkGroupIds?.includes(id))
  }
  return chain
}

/** what folder `gid` hands down: its own defaults over its parents' */
export function folderDefaults (groups: BookmarkGroup[], gid?: string): Partial<Bookmark> {
  const out: Fields = {}
  for (const g of groupChain(groups, gid)) {
    for (const [k, v] of Object.entries(g.defaults || {})) if (!notInherited.has(k) && !isUnset(v)) out[k] = v
  }
  return out
}

/** what folder `gid` gets from the folders above it */
export function parentDefaults (groups: BookmarkGroup[], gid: string): Partial<Bookmark> {
  return folderDefaults(groups, groupChain(groups, gid).at(-2)?.id)
}

/** a bookmark as it connects: unset own fields filled from `inherited`, leftover nulls dropped */
export function applyInherited<T extends Partial<Bookmark>> (b: T, inherited: Partial<Bookmark>): T {
  const out: Fields = b.inherit === false ? { ...b } : { ...inherited, ...b }
  for (const [k, v] of Object.entries(out)) {
    if (isUnset(v) && b.inherit !== false && !isUnset((inherited as Fields)[k])) out[k] = (inherited as Fields)[k]
    else if (v === null) delete out[k]
  }
  return out as T
}

/** what a bookmark stores: fields equal to the inherited value become null, so they stay linked */
export function stripInherited<T extends Partial<Bookmark>> (b: T, inherited: Partial<Bookmark>): T {
  if (b.inherit === false) return b
  const out: Fields = { ...b }
  for (const [k, v] of Object.entries(inherited)) if (same(out[k], v)) out[k] = null
  return out as T
}

/** a folder's defaults as saved: unset fields dropped */
export function cleanDefaults (v: Fields): Partial<Bookmark> {
  return Object.fromEntries(Object.entries(v).filter(([k, x]) => k !== 'inherit' && !isUnset(x)))
}
