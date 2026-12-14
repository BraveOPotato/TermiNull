/** Geometry for the draggable dividers between workspace panes. */
const sum = (a: number[]) => a.reduce((x, y) => x + y, 0)
/** % position of the boundary before track i */
const edge = (a: number[], i: number) => sum(a.slice(0, i)) / sum(a) * 100

/** Pane dividers: one per boundary between different areas, spanning only where it separates them. */
export function dividers (grid: string[][], cols: number[], rows: number[]) {
  const out: { axis: 'col' | 'row', i: number, at: number, from: number, to: number }[] = []
  for (let i = 1; i < cols.length; i++) {
    const rs = grid.flatMap((r, ri) => r[i - 1] !== r[i] ? [ri] : [])
    if (rs.length) out.push({ axis: 'col', i, at: edge(cols, i), from: edge(rows, rs[0]), to: edge(rows, rs[rs.length - 1] + 1) })
  }
  for (let i = 1; i < rows.length; i++) {
    const cs = grid[0].flatMap((_, ci) => grid[i - 1][ci] !== grid[i][ci] ? [ci] : [])
    if (cs.length) out.push({ axis: 'row', i, at: edge(rows, i), from: edge(cols, cs[0]), to: edge(cols, cs[cs.length - 1] + 1) })
  }
  return out
}

/** move the boundary before track i to pct (0-100), keeping both neighbours >= 10% */
export function moveEdge (a: number[], i: number, pct: number) {
  const total = sum(a)
  const before = edge(a, i - 1)
  const pair = (a[i - 1] + a[i]) / total * 100
  const left = Math.min(pair - 10, Math.max(10, pct - before))
  const next = [...a]
  next[i - 1] = left / 100 * total
  next[i] = (pair - left) / 100 * total
  return next
}
