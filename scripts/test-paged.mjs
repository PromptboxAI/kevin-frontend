// Parallel page reads for claim-wide lists: order, bounds, concurrency.
//
//   npm run test:paged
//
// Lives in scripts/ for the same reason as the other suites: the app tsconfig
// would reject a node:test file under src/.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PAGE_CONCURRENCY, fetchPages, pageCount } from '../src/lib/paged.ts'

test('pages are returned in index order, not completion order', async () => {
  // Page 0 is deliberately the slowest, so completion order would invert.
  const out = await fetchPages(5, async (i) => {
    await new Promise((r) => setTimeout(r, (5 - i) * 4))
    return `page${i}`
  })
  assert.deepEqual(out, ['page0', 'page1', 'page2', 'page3', 'page4'])
})

test('never more than the limit in flight, and everything is fetched', async () => {
  assert.equal(PAGE_CONCURRENCY, 6)
  let live = 0
  let peak = 0
  const out = await fetchPages(
    20,
    async (i) => {
      live += 1
      peak = Math.max(peak, live)
      await new Promise((r) => setTimeout(r, 1))
      live -= 1
      return i
    },
    6,
  )
  assert.deepEqual(out, Array.from({ length: 20 }, (_, i) => i))
  assert.ok(peak <= 6, `peak ${peak}`)
})

test('nothing to fetch is not an error', async () => {
  assert.deepEqual(await fetchPages(0, async () => assert.fail('should not run')), [])
  assert.deepEqual(await fetchPages(-3, async () => assert.fail('should not run')), [])
})

test('a rejection propagates rather than returning a short list', async () => {
  // A partially-read claim that LOOKS complete is the whole failure mode.
  await assert.rejects(
    fetchPages(6, async (i) => {
      if (i === 3) throw new Error('boom')
      return i
    }),
    /boom/,
  )
})

test('pageCount covers the count and respects the ceiling', () => {
  assert.equal(pageCount(1600, 100, 200), 16)
  assert.equal(pageCount(1601, 100, 200), 17)
  assert.equal(pageCount(2250, 500, 40), 5)
  assert.equal(pageCount(100, 100, 200), 1)
  // The guard: a server claiming more than it can serve is bounded, not
  // allowed to spin.
  assert.equal(pageCount(10_000_000, 100, 200), 200)
  assert.equal(pageCount(0, 100, 200), 0)
  assert.equal(pageCount(50, 0, 200), 0)
})
