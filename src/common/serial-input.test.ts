import assert from 'node:assert/strict'
import { parseSerialInput as p } from './serial-input.ts'

assert.deepEqual(p('1B 41 0d', 'hex'), [27, 65, 13])
assert.deepEqual(p('0x1b,0x41', 'hex'), [27, 65])
assert.deepEqual(p('1B410D', 'hex'), [27, 65, 13])
assert.deepEqual(p('27 65 13', 'dec'), [27, 65, 13])
assert.deepEqual(p('00011011 0b1', 'bin'), [27, 1])
assert.deepEqual(p('a\\r\\x41', 'ascii'), [97, 13, 65])
assert.throws(() => p('1B4', 'hex'))
assert.throws(() => p('256', 'dec'))
assert.throws(() => p('é€', 'ascii'))
console.log('serial input ok')
