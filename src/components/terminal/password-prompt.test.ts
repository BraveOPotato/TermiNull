import assert from 'node:assert/strict'
import { createPasswordWatch } from './password-prompt.ts'

let ev: string[] = []
const w = createPasswordWatch(() => ev.push('detect'), () => ev.push('cancel'))
w.output('$ sudo ls\r\n[sudo] pass')
assert.deepEqual(ev, []) // split prompt
w.output('word for bob: ')
assert.deepEqual(ev, ['detect'])
w.output('\x1b[0m') // more noise doesn't re-fire
w.input('x') // no echo comes back: still a password prompt
w.output('')
assert.ok(w.detected)
w.input('\r')
assert.deepEqual(ev, ['detect', 'cancel'])

ev = []
w.output('\x1b[1mPassword:\x1b[0m ')
w.input('a')
w.output('a') // echoed -> not secret input
assert.deepEqual(ev, ['detect', 'cancel'])
w.output('$ echo password is set\r\n')
assert.deepEqual(ev, ['detect', 'cancel'])
console.log('password-prompt ok')
