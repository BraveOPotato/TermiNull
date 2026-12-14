import assert from 'node:assert/strict'
import { test } from 'node:test'
import { moveBookmarkGroup } from './move-bookmark-group.ts'
import type { BookmarkGroup } from '../types'

const fixtures = (): BookmarkGroup[] => [
  { id: 'a', title: 'A', bookmarkIds: ['bookmark'], bookmarkGroupIds: ['child'] },
  { id: 'child', title: 'Child', bookmarkIds: [], bookmarkGroupIds: ['grandchild'] },
  { id: 'grandchild', title: 'Grandchild', bookmarkIds: [] },
  { id: 'b', title: 'B', bookmarkIds: [], bookmarkGroupIds: ['other'] },
  { id: 'other', title: 'Other', bookmarkIds: [] }
]

test('nesting moves a whole subtree and preserves bookmarks and source data', () => {
  const groups = fixtures()
  const before = structuredClone(groups)
  const next = moveBookmarkGroup(groups, 'child', 'b')!
  assert.deepEqual(next.find(g => g.id === 'a')!.bookmarkGroupIds, [])
  assert.deepEqual(next.find(g => g.id === 'b')!.bookmarkGroupIds, ['child', 'other'])
  assert.deepEqual(next.find(g => g.id === 'child')!.bookmarkGroupIds, ['grandchild'])
  assert.equal(next.find(g => g.id === 'grandchild')!.level, 3)
  assert.deepEqual(next.find(g => g.id === 'a')!.bookmarkIds, ['bookmark'])
  assert.deepEqual(groups, before)
})

test('gaps move folders to the root or reorder siblings without duplicates', () => {
  const root = moveBookmarkGroup(fixtures(), 'child', 'b', 1)!
  const childIds = new Set(root.flatMap(g => g.bookmarkGroupIds || []))
  assert.deepEqual(root.filter(g => !childIds.has(g.id)).map(g => g.id), ['a', 'b', 'child'])
  assert.equal(root.find(g => g.id === 'child')!.level, 1)
  assert.equal(root.find(g => g.id === 'grandchild')!.level, 2)
  const nested = moveBookmarkGroup(fixtures(), 'child', 'b')!
  const reordered = moveBookmarkGroup(nested, 'child', 'other', 1)!
  assert.deepEqual(reordered.find(g => g.id === 'b')!.bookmarkGroupIds, ['other', 'child'])
  const before = moveBookmarkGroup(reordered, 'child', 'other', -1)!
  assert.deepEqual(before.find(g => g.id === 'b')!.bookmarkGroupIds, ['child', 'other'])
})

test('rejects self drops, descendant drops, and missing folders', () => {
  for (const position of [-1, 0, 1]) {
    assert.equal(moveBookmarkGroup(fixtures(), 'a', 'a', position), null)
    assert.equal(moveBookmarkGroup(fixtures(), 'a', 'grandchild', position), null)
  }
  assert.equal(moveBookmarkGroup(fixtures(), 'missing', 'b'), null)
  assert.equal(moveBookmarkGroup(fixtures(), 'a', 'missing'), null)
})
