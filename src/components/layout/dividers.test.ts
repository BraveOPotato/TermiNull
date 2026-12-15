import assert from 'node:assert/strict'
import { dividers, moveEdge } from './dividers.ts'

// r1c2: "a a" / "b c" -> a full-width row edge, and a column edge only in the bottom row
const d = dividers([['a', 'a'], ['b', 'c']], [1, 1], [1, 1])
assert.deepEqual(d, [
  { axis: 'col', i: 1, at: 50, from: 50, to: 100 },
  { axis: 'row', i: 1, at: 50, from: 0, to: 100 }
])
// move the edge to 70%: sizes keep their total
assert.deepEqual(moveEdge([1, 1], 1, 70).map(x => +x.toFixed(2)), [1.4, 0.6])
// clamped to 10% per side
assert.deepEqual(moveEdge([1, 1], 1, 99).map(x => +x.toFixed(2)), [1.8, 0.2])
console.log('layout ok')
