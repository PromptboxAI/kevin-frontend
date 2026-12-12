// The Photos tab's two bulk actions -- "make line items" and delete -- and the
// rules each has to get right, asserted.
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
import {
  PHOTO_DELETE_CHUNK,
  chunkIds,
  deleteSummary,
  runPhotoDeletes,
  tallyDeletes,
} from '../src/lib/photo-delete.ts'
import { BULK_ATTEMPTS, BULK_RETRY, BULK_RETRY_STATUS } from '../src/lib/bulk-waves.ts'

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

// ---------------------------------------------------------------------------
// Deleting photos (ask 48: any session, processed or not).
// ---------------------------------------------------------------------------

const ack = (extra = {}) => ({ status: 'ok', deleted: [], skipped: [], refused: [], ...extra })

test('ids go out in order, 200 to a request', () => {
  assert.equal(PHOTO_DELETE_CHUNK, 200)
  const ids = Array.from({ length: 427 }, (_, i) => i + 1)
  const chunks = chunkIds(ids)
  assert.deepEqual(
    chunks.map((c) => c.length),
    [200, 200, 27],
  )
  assert.deepEqual(chunks.flat(), ids)
  assert.deepEqual(chunkIds([]), [])
  assert.throws(() => chunkIds(ids, 0))
})

test('the tally splits the two refusals apart', () => {
  const t = tallyDeletes([
    ack({ deleted: [1, 2, 3], skipped: [9] }),
    ack({
      deleted: [4],
      refused: [
        { photo_id: 5, reason: 'backs_line_item' },
        { photo_id: 6, reason: 'clustering' },
        { photo_id: 7, reason: 'backs_line_item' },
      ],
    }),
  ])
  assert.deepEqual(t, { deleted: 4, skipped: 1, backing: 2, clustering: 1, unreached: 0 })
})

test('an unknown reason counts as kept, never as deleted', () => {
  // The enum is closed, so this is the server adding to it -- which must not
  // read as "deleted" and must not be dropped from the count either.
  const t = tallyDeletes([ack({ refused: [{ photo_id: 1, reason: 'something_new' }] })])
  assert.equal(t.backing, 1)
  assert.equal(t.deleted, 0)
})

test('the summary names every bucket that is not zero', () => {
  assert.equal(
    deleteSummary({ deleted: 427, skipped: 0, backing: 0, clustering: 0, unreached: 0 }),
    'Deleted 427 photos.',
  )
  assert.match(
    deleteSummary({ deleted: 1, skipped: 0, backing: 0, clustering: 0, unreached: 0 }),
    /Deleted 1 photo\./,
  )

  const partial = deleteSummary({ deleted: 400, skipped: 0, backing: 20, clustering: 7, unreached: 0 })
  assert.match(partial, /Deleted 400 photos\./)
  assert.match(partial, /20 back a line item/)
  assert.match(partial, /off the line first/)
  assert.match(partial, /7 could not be deleted while Kevin is grouping/)

  // Singular, because "1 back a line item and were kept" is the kind of thing
  // that makes an adjuster distrust the rest of the sentence.
  assert.match(
    deleteSummary({ deleted: 0, skipped: 0, backing: 1, clustering: 0, unreached: 0 }),
    /1 backs a line item and was kept/,
  )

  assert.match(
    deleteSummary({ deleted: 0, skipped: 0, backing: 0, clustering: 0, unreached: 12 }),
    new RegExp(`12 were not reached after ${BULK_ATTEMPTS} tries`),
  )

  // Both ends of "nothing happened", told apart.
  assert.equal(
    deleteSummary({ deleted: 0, skipped: 3, backing: 0, clustering: 0, unreached: 0 }),
    'Those photos were already gone.',
  )
  assert.equal(
    deleteSummary({ deleted: 0, skipped: 0, backing: 0, clustering: 0, unreached: 0 }),
    'Nothing was deleted.',
  )
})

test('the run walks the chunks and reports progress as it goes', async () => {
  const sent = []
  const progress = []
  const { acks, unreached } = await runPhotoDeletes(
    Array.from({ length: 450 }, (_, i) => i + 1),
    (chunk) => {
      sent.push(chunk.length)
      return Promise.resolve(ack({ deleted: chunk }))
    },
    (done) => progress.push(done),
    BULK_RETRY,
  )
  assert.deepEqual(sent, [200, 200, 50])
  assert.deepEqual(progress, [200, 400, 450])
  assert.equal(unreached, 0)
  assert.equal(tallyDeletes(acks).deleted, 450)
})

test('a transient status retries, and a chunk that never answers is counted not lost', async () => {
  let calls = 0
  const { acks, unreached } = await runPhotoDeletes(
    [1, 2],
    () => {
      calls += 1
      // First chunk (one call) hiccups once then lands; there is only one
      // chunk here, so this asserts the retry rather than the walk.
      return calls === 1
        ? Promise.reject(Object.assign(new Error('bad gateway'), { status: 502 }))
        : Promise.resolve(ack({ deleted: [1, 2] }))
    },
    () => {},
    BULK_RETRY,
  )
  assert.equal(calls, 2)
  assert.equal(unreached, 0)
  assert.equal(tallyDeletes(acks).deleted, 2)

  const dead = await runPhotoDeletes(
    [7],
    () => Promise.reject(Object.assign(new Error('gone away'), { status: 503 })),
    () => {},
    BULK_RETRY,
  )
  assert.equal(dead.unreached, 1)
  assert.deepEqual(dead.acks, [])
  assert.match(deleteSummary(tallyDeletes(dead.acks, dead.unreached)), /not reached/)
})

test('a real refusal throws instead of retrying 400 more times', async () => {
  let calls = 0
  await assert.rejects(
    runPhotoDeletes(
      [1],
      () => {
        calls += 1
        return Promise.reject(Object.assign(new Error('not yours'), { status: 403 }))
      },
      () => {},
      BULK_RETRY,
    ),
    /not yours/,
  )
  assert.equal(calls, 1)
})

test('the delete runner retries on exactly the shared policy, not its own copy', () => {
  // The one thing a second copy of the status set would break: these must BE
  // the shared values, not agree with them today.
  assert.equal(BULK_RETRY.attempts, BULK_ATTEMPTS)
  assert.equal(BULK_RETRY.retryStatus, BULK_RETRY_STATUS)
  assert.ok(BULK_RETRY.retryStatus.has(502))
  assert.ok(!BULK_RETRY.retryStatus.has(403))
})
