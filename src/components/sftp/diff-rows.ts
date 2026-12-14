import { diffLines } from 'diff'

/** rows of [left line, right line, kind]: unchanged, removed (left only), added (right only) */
export function sideBySide (a: string, b: string) {
  const rows: [string | null, string | null, 'same' | 'del' | 'add' | 'mod'][] = []
  const parts = diffLines(a, b)
  const lines = (v: string) => v.replace(/\n$/, '').split('\n')
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]
    if (!p.added && !p.removed) { lines(p.value).forEach(l => rows.push([l, l, 'same'])); continue }
    // a removal followed by an addition is a change: pair them up line by line
    const del = p.removed ? lines(p.value) : []
    const add = p.added ? lines(p.value) : (parts[i + 1]?.added ? lines(parts[++i].value) : [])
    for (let j = 0; j < Math.max(del.length, add.length); j++) {
      const [l, r] = [del[j] ?? null, add[j] ?? null]
      rows.push([l, r, l !== null && r !== null ? 'mod' : l !== null ? 'del' : 'add'])
    }
  }
  return rows
}
