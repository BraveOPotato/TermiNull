/** Path + formatting helpers for the file panels. Local Windows paths use `\`. */

const isWinPath = (p: string, fsId: string) => fsId === 'local' && /^[a-zA-Z]:/.test(p)

export function joinPath (dir: string, name: string, fsId: string) {
  const sep = isWinPath(dir, fsId) ? '\\' : '/'
  return dir.endsWith(sep) ? dir + name : dir + sep + name
}

/** `/a/b` -> [/, a, b] with the path each one opens (C:\ style roots too) */
export function pathCrumbs (p: string, fsId: string) {
  const sep = isWinPath(p, fsId) ? '\\' : '/'
  const parts = p.split(sep).filter(Boolean)
  const root = sep === '/' ? '/' : (parts.shift() || '') + '\\'
  const out = [{ name: root, path: root }]
  let cur = root
  for (const name of parts) {
    cur = cur.endsWith(sep) ? cur + name : cur + sep + name
    out.push({ name, path: cur })
  }
  return out
}

/**
 * Which crumbs fit in `chars` characters: the root and the last crumb always
 * show; ancestors are dropped whole from the left (they go in a "…" menu).
 */
/**
 * Which ancestors fit in `room` (same unit as `size`, default: characters).
 * Root, parent and current folder always stay; the rest collapse into "…" oldest first.
 */
export function fitCrumbs<C extends { name: string }> (crumbs: C[], room: number, size: (c: C) => number = c => c.name.length, sep = 3, more = 4) {
  if (crumbs.length <= 3) return { hidden: [] as C[], shown: crumbs }
  const [root, ...rest] = crumbs
  const total = (xs: C[]) => xs.reduce((n, c) => n + size(c) + sep, 0)
  if (size(root) + total(rest) <= room) return { hidden: [] as C[], shown: crumbs }
  let from = rest.length - 2
  let used = size(root) + more + sep + total(rest.slice(from))
  while (from > 0 && used + size(rest[from - 1]) + sep <= room) used += size(rest[--from]) + sep
  return { hidden: rest.slice(0, from), shown: [root, ...rest.slice(from)] }
}

export function parentDir (p: string, fsId: string) {
  const sep = isWinPath(p, fsId) ? '\\' : '/'
  const trimmed = p.length > 1 && p.endsWith(sep) ? p.slice(0, -1) : p
  const i = trimmed.lastIndexOf(sep)
  if (i <= 0) return sep === '/' ? '/' : trimmed.slice(0, 3)
  const parent = trimmed.slice(0, i)
  return sep === '\\' && parent.length === 2 ? parent + '\\' : parent
}

export function fileSize (n: number) {
  const u = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++ }
  return `${i ? n.toFixed(1) : n} ${u[i]}`
}

export function formatTime (ms: number) {
  if (!ms) return '-'
  const d = new Date(ms)
  const p = (x: number) => String(x).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export function modeToString (mode: number, isDir: boolean) {
  const rwx = ['---', '--x', '-w-', '-wx', 'r--', 'r-x', 'rw-', 'rwx']
  const m = mode & 0o777
  return (isDir ? 'd' : '-') + rwx[(m >> 6) & 7] + rwx[(m >> 3) & 7] + rwx[m & 7]
}

export function speed (bytes: number, ms: number) {
  return ms > 0 ? fileSize(Math.round(bytes / (ms / 1000))) + '/s' : ''
}

/** drag data of file-list rows: { from: 'local' | 'remote', entries, paths } */
export const dragMime = 'application/x-terminull-files'
