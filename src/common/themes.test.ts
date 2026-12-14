// Self-check: node src/common/themes.test.ts
import assert from 'node:assert/strict'
import { isColorDark } from './themes.ts'

assert.equal(isColorDark('#10B981'), false) // 6 digits, not read as #10B
assert.equal(isColorDark('#000000'), true)
assert.equal(isColorDark('#fff'), false)
assert.equal(isColorDark('#123'), true)
assert.equal(isColorDark('#EE0000', 50), false) // brand-icon: only near-black logos follow the text color
assert.equal(isColorDark('#181717', 50), true)
console.log('ok')
