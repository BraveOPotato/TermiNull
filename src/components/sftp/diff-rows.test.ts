import assert from 'node:assert/strict'
import { sideBySide } from './diff-rows.ts'

assert.deepEqual(sideBySide('a\nb\nc\n', 'a\nB\nc\nd\n'), [
  ['a', 'a', 'same'], ['b', 'B', 'mod'], ['c', 'c', 'same'], [null, 'd', 'add']
])
assert.deepEqual(sideBySide('x\ny\n', 'y\n'), [['x', null, 'del'], ['y', 'y', 'same']])
assert.deepEqual(sideBySide('1\n2\n', '9\n'), [['1', '9', 'mod'], ['2', null, 'del']])
console.log('ok')
