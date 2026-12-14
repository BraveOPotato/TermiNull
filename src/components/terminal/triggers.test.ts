import assert from 'node:assert/strict'
import { TriggerEngine, expandControlChars, normalizeTrigger, validateTriggers } from './triggers.ts'

assert.equal(expandControlChars('a\\r^C\\x41\\q'), 'a\r\x03A\\q')

let t = 1000
const sent: string[] = []
const fired: string[] = []
const e = new TriggerEngine(s => sent.push(s), f => fired.push(f.kind), () => t)
e.setTriggers([
  normalizeTrigger({ id: 'more', match: { type: 'text', value: '--More--' }, action: { value: ' ' }, sendEnter: false, cooldownMs: 100 } as never),
  normalizeTrigger({ id: 'yn', match: { type: 'regex', value: 'sure\\? \\[y/n\\]' }, action: { value: 'y' }, mode: 'once' } as never),
  normalizeTrigger({ id: 'n', match: { type: 'text', value: 'boom' }, action: { type: 'notify' }, mode: 'repeat' } as never)
])
e.push('line\r\n\x1b[7m--Mo')       // split match and split escape
e.push('re--\x1b[0m')
assert.deepEqual(sent, [' '])
t = 1050
e.push(' --More--')                 // inside cooldown: used up, not fired
t = 1500
e.push('x')                         // the suppressed one never fires later
assert.deepEqual(sent, [' '])
e.push('--MORE--')                  // case-insensitive by default
e.push('sure? [y/n] sure? [y/n]')   // once
e.push('boom boom')
assert.deepEqual(sent, [' ', ' ', 'y\r'])
assert.deepEqual(fired, ['send', 'send', 'send', 'notify', 'notify'])
// an edited rule only sees output after the edit
e.setTriggers([normalizeTrigger({ id: 'n', match: { type: 'text', value: 'boom' }, action: { value: 'z' }, mode: 'repeat' } as never)])
e.push('')
assert.equal(sent.length, 3)
e.push('boom')
assert.deepEqual(sent.at(-1), 'z\r')
assert.equal(validateTriggers([{ match: { type: 'regex', value: '(' } }]).length, 1)
console.log('triggers ok')
