import assert from 'node:assert/strict'
import { alternatives, eventCombo, matches } from './key-combo.ts'

const key = (code: string, mods: Partial<KeyboardEvent> = {}) => ({ type: 'keydown', code, ...mods }) as KeyboardEvent
assert.equal(eventCombo(key('KeyQ', { ctrlKey: true, shiftKey: true })), 'ctrl+shift+q')
assert.equal(eventCombo(key('KeyH', { altKey: true, shiftKey: true })), 'shift+alt+h')
assert.equal(eventCombo(key('ArrowUp', { metaKey: true })), 'meta+↑')
assert.equal(eventCombo(key('KeyA')), '') // plain keys belong to the program
assert.equal(eventCombo(key('ShiftLeft', { shiftKey: true })), '')
assert.equal(eventCombo({ type: 'wheel', deltaY: -3, ctrlKey: true } as WheelEvent), 'ctrl+▲')

// saved modifier order doesn't matter
assert.ok(matches('shift+alt+h', 'alt+shift+h'))
assert.ok(matches('ctrl+shift+l', 'ctrl+l,ctrl+shift+l'))
assert.ok(!matches('', 'ctrl+l'))
assert.deepEqual(alternatives('ctrl+,,alt+x'), ['ctrl+,', 'alt+x'])
assert.equal(alternatives('ctrl++')[0], 'ctrl++')
assert.equal(alternatives('alt+1-9').length, 9)
assert.ok(matches('shift+alt+3', 'alt+shift+1-9'))
console.log('key-combo ok')

import { fromAccelerator, toAccelerator } from './key-combo.ts'
assert.equal(toAccelerator('ctrl+2'), 'Control+2')
assert.equal(toAccelerator('shift+alt+k'), 'Shift+Alt+K')
assert.equal(toAccelerator('meta+↑', true), 'Command+Up')
assert.equal(toAccelerator('ctrl+f11'), 'Control+F11')
assert.equal(toAccelerator('ctrl+▲'), '')
assert.equal(fromAccelerator('Control+2'), 'ctrl+2')
assert.equal(fromAccelerator('CmdOrCtrl+Shift+Up'), 'ctrl+shift+↑')
assert.equal(fromAccelerator(toAccelerator('ctrl+alt+space')), 'ctrl+alt+space')
console.log('accelerator ok')
