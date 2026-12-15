// Self-check: node src/common/inherit.test.ts
import assert from 'node:assert/strict'
import { applyInherited, folderDefaults, groupChain, parentDefaults, stripInherited } from './inherit.ts'
import type { BookmarkGroup } from '../types.ts'

const groups: BookmarkGroup[] = [
  { id: 'root', title: 'prod', bookmarkIds: [], bookmarkGroupIds: ['eu'], defaults: { username: 'admin', port: 2222, color: '#f00', type: 'telnet' } },
  { id: 'eu', title: 'eu', bookmarkIds: ['b'], defaults: { port: 22, proxy: '' } },
  // a cycle must not hang
  { id: 'x', title: 'x', bookmarkIds: [], bookmarkGroupIds: ['y'] },
  { id: 'y', title: 'y', bookmarkIds: [], bookmarkGroupIds: ['x'] }
]

assert.deepEqual(groupChain(groups, 'eu').map(g => g.id), ['root', 'eu'])
assert.equal(groupChain(groups, 'x').length, 2)

// nearer folder wins, unset values and `type` are not handed down
const inh = folderDefaults(groups, 'eu')
assert.deepEqual(inh, { username: 'admin', port: 22, color: '#f00' })

// own values win; null / '' take the folder's; inherit:false ignores folders
const b = { id: 'b', type: 'ssh' as const, host: 'h', username: null as unknown as string, color: '#0f0', title: '' }
assert.deepEqual(applyInherited(b, inh), { id: 'b', type: 'ssh', host: 'h', username: 'admin', port: 22, color: '#0f0', title: '' })
assert.deepEqual(applyInherited({ ...b, inherit: false }, inh), { id: 'b', type: 'ssh', host: 'h', color: '#0f0', title: '', inherit: false })

// saving: values equal to the folder's become null (stay linked), the rest are overrides
assert.deepEqual(stripInherited({ id: 'b', username: 'admin', port: 2200, color: '#f00' }, inh), { id: 'b', username: null, port: 2200, color: null })
assert.deepEqual(stripInherited({ id: 'b', username: 'admin', inherit: false }, inh), { id: 'b', username: 'admin', inherit: false })

// a subfolder sees what its parents hand it; a root folder sees nothing
assert.deepEqual(parentDefaults(groups, 'eu'), { username: 'admin', port: 2222, color: '#f00' })
assert.deepEqual(parentDefaults(groups, 'root'), {})

console.log('inherit ok')
