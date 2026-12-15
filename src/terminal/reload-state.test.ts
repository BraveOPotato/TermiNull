import assert from 'node:assert/strict'
import { restoreCwdCommand } from './reload-state.ts'

assert.equal(restoreCwdCommand('/tmp/a b'), "cd -- '/tmp/a b'")
assert.equal(restoreCwdCommand("/it's"), `cd -- '/it'"'"'s'`)
assert.equal(restoreCwdCommand('/x\n rm -rf'), '')
assert.equal(restoreCwdCommand(''), '')
console.log('reload state ok')
