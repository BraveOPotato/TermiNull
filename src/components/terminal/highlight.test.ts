import assert from 'node:assert/strict'
import { compileKeywords, highlight } from './highlight.ts'

const p = compileKeywords([{ keyword: 'error', color: 'red' }, { keyword: 'err', color: 'green' }, { keyword: '(', color: 'red' }])
// earliest then shortest match wins an overlap (electerm's order); bad regexes are dropped
assert.equal(p.length, 2)
assert.equal(highlight('an Error here', p), 'an \x1b[32mErr\x1b[0mor here')
const q = compileKeywords([{ keyword: 'error', color: 'blue' }])
// escape sequences are never touched
assert.equal(highlight('\x1b[31merror\x1b]0;error\x07', q), '\x1b[31m\x1b[34merror\x1b[0m\x1b]0;error\x07')
assert.equal(highlight('x\x1bPerror', p), 'x\x1bPerror')
assert.equal(highlight('ok', []), 'ok')
console.log('highlight ok')
