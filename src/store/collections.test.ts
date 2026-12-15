// node --experimental-strip-types src/store/collections.test.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { collectionNames, collections, syncGroups } from './collections.ts'

// the Rust allow-list and encrypted set must match the table
const rs = readFileSync(new URL('../../crates/core/src/db.rs', import.meta.url), 'utf8')
const list = (name: string) => [...rs.match(new RegExp(`const ${name}: &\\[&str\\] = &\\[([^\\]]*)\\]`))![1].matchAll(/"(\w+)"/g)].map(m => m[1]).sort()
assert.deepEqual(list('COLLECTIONS'), [...collectionNames].sort(), 'db.rs COLLECTIONS')
assert.deepEqual(list('ENCRYPTED'), collectionNames.filter(n => collections[n].secret).sort(), 'db.rs ENCRYPTED (+ CONFIG)')

// accepting plaintext is an exception to encrypting a secret
for (const n of collectionNames) {
  if (collections[n].plainFromElecterm) assert.ok(collections[n].secret, `${n}: plainFromElecterm only makes sense for a secret`)
}
assert.deepEqual(syncGroups.bookmarks, ['bookmarks', 'bookmarkGroups'])
assert.deepEqual(Object.keys(syncGroups), ['settings', 'bookmarks', 'terminalThemes', 'quickCommands', 'profiles', 'addressBookmarks', 'workspaces', 'triggers'])
console.log('ok')
