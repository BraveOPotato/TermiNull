/**
 * Every persisted collection and what it holds. The store's initial state,
 * loading, sync and backups all derive from this table; the Rust side keeps
 * the same names and secrets in crates/core/src/db.rs (collections.test.ts
 * checks the two agree).
 */
import type { Collection, Collections } from '../types'

interface Spec {
  /** holds passwords or typed commands: encrypted at rest and in sync */
  secret?: boolean
  /** the settings-sync checkbox that carries it; unset = never leaves this machine */
  sync?: string
  /** electerm uploads it unencrypted, so a plaintext download is accepted even with a sync password */
  plainFromElecterm?: boolean
}

export const collections: Record<Collection, Spec> = {
  bookmarks: { secret: true, sync: 'bookmarks' },
  // folder defaults can hold a password
  bookmarkGroups: { secret: true, sync: 'bookmarks', plainFromElecterm: true },
  terminalThemes: { sync: 'terminalThemes' },
  quickCommands: { sync: 'quickCommands' },
  profiles: { secret: true, sync: 'profiles' },
  addressBookmarks: { sync: 'addressBookmarks' },
  workspaces: { sync: 'workspaces' },
  triggers: { sync: 'triggers' },
  history: { secret: true },
  terminalCommandHistory: { secret: true },
  transferHistory: {}
}

export const collectionNames = Object.keys(collections) as Collection[]

export const emptyCollections = () => Object.fromEntries(collectionNames.map(n => [n, []])) as unknown as Collections

/** sync checkbox -> the collections it carries ('settings' is the config) */
export const syncGroups: Record<string, Collection[]> = { settings: [] }
for (const n of collectionNames) {
  const g = collections[n].sync
  if (g) (syncGroups[g] ||= []).push(n)
}
