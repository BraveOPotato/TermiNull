import assert from 'node:assert/strict'
import { createAskGroup, createOutputWatch, createRecorder, keySequence, quickCommandSteps, runSteps } from './automation.ts'

assert.equal(keySequence('ctrl+c'), '\x03')
assert.equal(keySequence('Up', { applicationCursor: true }), '\x1bOA')
assert.equal(keySequence('nope'), '')

const steps = quickCommandSteps({
  inputOnly: true,
  commands: [
    { command: 'ls' },                                        // old step: follows inputOnly
    { type: 'key', key: 'Ctrl+C', repeat: 2, delay: 0 },
    { type: 'wait', text: 'Password:', timeout: 1, delay: 0 },
    { type: 'prompt', text: 'pw', delay: 0 },
    { type: 'command', command: 'echo {{x}}', enter: true, delay: 0 }
  ]
})
assert.deepEqual(steps.map(s => s.type), ['text', 'key', 'wait', 'prompt', 'text'])
assert.equal(steps[0].delay, 100)

const sent: string[] = []
const watch = createOutputWatch()
watch.push('Password: old prompt')
const group = createAskGroup(() => ({ answer: Promise.resolve('secret'), close () {} }))
const run = runSteps(steps, {
  send: s => { sent.push(s); watch.mark() },
  watchText: watch.watch,
  askInput: (s, i) => group.ask(s, i, 'tab1'),
  resolveText: s => s.replace('{{x}}', 'X')
})
setTimeout(() => watch.push('\x1b[1mPASS\x1b[0mWORD:'), 150) // after the mark, coloured, any case
const r = await run.done
assert.equal(r.status, 'done')
assert.deepEqual(sent, ['ls', '\x03\x03', 'secret\r', 'echo X\r'])

// a wait that never matches times out
const r2 = await runSteps([{ type: 'wait', value: 'never', timeout: 50, delay: 0 }], { send () {}, watchText: createOutputWatch().watch }).done
assert.equal(r2.status, 'timeout')
// stop right away sends nothing
const sent3: string[] = []
const r3 = runSteps([{ type: 'text', value: 'x', enter: true, delay: 0 }], { send: s => sent3.push(s) })
r3.stop()
assert.equal((await r3.done).status, 'stopped')
assert.equal(sent3.length, 0)

let n = 0
const rec = createRecorder(() => String(n++))
for (const c of ['l', 's', 'x', '\x7f', '\r', '\x1b[A', '\x1b[A', 'ab', '\x03']) rec.push(c)
assert.equal(rec.count(), 4)
assert.deepEqual(rec.done().map(s => s.type + ':' + (s.command ?? s.key) + (s.repeat > 1 ? 'x' + s.repeat : '')),
  ['command:ls', 'key:Upx2', 'command:ab', 'key:Ctrl+C'])
console.log('automation ok')
