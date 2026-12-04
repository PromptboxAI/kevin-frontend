// Bulk "make line items" from the Photos tab: the ordering rules, asserted.
//
//   npm run test:photos
//
// Lives in scripts/ for the same reason as test-import-rules.mjs: the app
// tsconfig would reject a node:test file under src/.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ATTACH_CONCURRENCY,
  BULK_CONFIRM_AT,
  PROMOTE_CHUNK,
  chunkPhotos,
  groupsToExclude,
  mapLimit,
  pairRows,
  needsConfirm,
  promotablePhotos,
  promoteSummary,
} from '../src/lib/photo-promote.ts'

const photo = (photo_id, extra = {}) => ({
  photo_id,
  item_id: null,
  session_id: 1,
  state: 'staged',
  note: null,
  room: null,
  status: 'clustered',
  ...extra,
})

test('a photo that already backs a line is never promotable', () => {
  const photos = [photo(1), photo(2, { item_id: 55 }), photo(3, { state: 'unattached', status: null })]
  assert.deepEqual(
    promotablePhotos(photos).map((p) => p.photo_id),
    [1, 3],
  )
})

test('promotable spans both empty buckets, not just the staged one', () => {
  // An `idle` photo -- unlinked from a row, or its set promoted to nothing --
  // is as promotable as a staged one. Filtering on the bucket would have
  // dropped it.
  const idle = photo(9, { state: 'staged', status: 'promoted' })
  assert.deepEqual(promotablePhotos([idle]).map((p) => p.photo_id), [9])
})

test('chunks respect the server cap and keep order', () => {
  assert.equal(PROMOTE_CHUNK, 500)
  const xs = Array.from({ length: 1201 }, (_, i) => i)
  const chunks = chunkPhotos(xs)
  assert.deepEqual(chunks.map((c) => c.length), [500, 500, 201])
  assert.deepEqual(chunks.flat(), xs)
  assert.deepEqual(chunkPhotos([], 3), [])
  assert.throws(() => chunkPhotos([1], 0))
})

test('only live `item` sets holding a selected photo are excluded, once each', () => {
  const groups = [
    { group_key: 'a', kind: 'item', photos: [{ id: 1 }, { id: 2 }] },
    { group_key: 'b', kind: 'item', photos: [{ id: 3 }] },
    { group_key: 'c', kind: 'context', photos: [{ id: 4 }] },
    { group_key: 'd', kind: 'item', photos: [{ id: 5 }] },
  ]
  // 1 and 2 share set 'a' -- one PATCH, not two. 'c' already promotes to
  // nothing. 'd' holds nothing selected.
  assert.deepEqual(groupsToExclude(groups, new Set([1, 2, 4])), ['a'])
  assert.deepEqual(groupsToExclude(groups, new Set([1, 3])), ['a', 'b'])
  assert.deepEqual(groupsToExclude([], new Set([1])), [])
})

test('rows pair with photos by position, and a short answer is reported', () => {
  const ps = [photo(10), photo(11), photo(12)]
  const full = pairRows(ps, [100, 101, 102])
  assert.equal(full.short, false)
  assert.deepEqual(
    full.pairs.map((p) => [p.photo.photo_id, p.rowId]),
    [
      [10, 100],
      [11, 101],
      [12, 102],
    ],
  )
  // A short answer must never slide photo 12 onto row 101.
  const short = pairRows(ps, [100, 101])
  assert.equal(short.short, true)
  assert.equal(short.pairs.length, 2)
  assert.deepEqual(short.pairs.at(-1), { photo: ps[1], rowId: 101 })
})

test('mapLimit runs everything, never more than the limit at once', async () => {
  assert.equal(ATTACH_CONCURRENCY, 6)
  const seen = []
  let live = 0
  let peak = 0
  await mapLimit(Array.from({ length: 25 }, (_, i) => i), 6, async (i) => {
    live += 1
    peak = Math.max(peak, live)
    await new Promise((r) => setTimeout(r, 1))
    seen.push(i)
    live -= 1
  })
  assert.equal(seen.length, 25)
  assert.deepEqual([...seen].sort((a, b) => a - b), Array.from({ length: 25 }, (_, i) => i))
  assert.ok(peak <= 6, `peak concurrency ${peak}`)
  await mapLimit([], 6, async () => assert.fail('should not run'))
})

test('the summary says the awkward parts out loud', () => {
  assert.match(promoteSummary({ done: 51, orphanRows: 0, skipped: 0 }), /^Created 51 lines/)
  assert.match(promoteSummary({ done: 1, orphanRows: 0, skipped: 0 }), /Created 1 line\b/)
  const partial = promoteSummary({ done: 48, orphanRows: 2, skipped: 10 })
  assert.match(partial, /blank/)
  assert.match(partial, /still on the claim/)
  assert.match(partial, /10 were not reached/)
  assert.equal(promoteSummary({ done: 0, orphanRows: 0, skipped: 4 }), 'Nothing was created.')
})

test('a big selection asks before it fires, a small one does not', () => {
  assert.equal(BULK_CONFIRM_AT, 50)
  assert.equal(needsConfirm(1), false)
  assert.equal(needsConfirm(50), false)
  assert.equal(needsConfirm(51), true)
  assert.equal(needsConfirm(1328), true)
})
