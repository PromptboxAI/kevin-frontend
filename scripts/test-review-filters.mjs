// The "before you send it" checks: one predicate, two screens.
//
//   npm run test:review
//
// The export page COUNTS with these and the worksheet FILTERS with them, so a
// predicate that drifts shows the adjuster "5 to look at" and then five
// different rows. Lives in scripts/ for the same reason as the other suites:
// the app tsconfig would reject a node:test file under src/.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  REVIEW_FILTERS,
  REVIEW_LABEL,
  isReviewFilter,
  matchesReview,
  reviewHref,
} from '../src/lib/review-filters.ts'

const line = (extra = {}) => ({
  rcv: 120,
  status: 'completed',
  model_number: 'WRS325',
  category: 'Major Appliances',
  description: 'Refrigerator',
  manual_source_url: null,
  alternative_sources: [{ merchant: 'a' }],
  valuation_basis: 'retail',
  ...extra,
})

test('every filter has a label and survives the url round trip', () => {
  for (const f of REVIEW_FILTERS) {
    assert.ok(REVIEW_LABEL[f], `no label for ${f}`)
    assert.equal(isReviewFilter(f), true)
    assert.match(reviewHref('hansen-contents', f), new RegExp(`review=${f}$`))
  }
  assert.equal(isReviewFilter('nonsense'), false)
  assert.equal(isReviewFilter(''), false)
  assert.equal(isReviewFilter(null), false)
})

test('an empty filter matches everything, so state passes straight through', () => {
  assert.equal(matchesReview(line(), ''), true)
  assert.equal(matchesReview(line({ rcv: null }), ''), true)
})

test('unpriced is a null price AND needs_manual, never one of them', () => {
  assert.equal(matchesReview(line({ rcv: null, status: 'needs_manual' }), 'unpriced'), true)
  // Hand-priced by the adjuster: not unpriced.
  assert.equal(matchesReview(line({ rcv: 80, status: 'needs_manual' }), 'unpriced'), false)
  // Null price without the flag (mid-processing): not the adjuster's problem yet.
  assert.equal(matchesReview(line({ rcv: null, status: 'processing' }), 'unpriced'), false)
})

test('no_model / no_class / no_desc read blank, not merely falsy', () => {
  assert.equal(matchesReview(line({ model_number: '   ' }), 'no_model'), true)
  assert.equal(matchesReview(line({ model_number: null }), 'no_model'), true)
  assert.equal(matchesReview(line(), 'no_model'), false)
  assert.equal(matchesReview(line({ category: null }), 'no_class'), true)
  assert.equal(matchesReview(line({ description: ' ' }), 'no_desc'), true)
})

test('no_source is a price with nothing behind it', () => {
  // The real case, 2026-12-04: a written inventory imported with its own
  // prices and a Link column that held the word "Link".
  const imported = line({
    valuation_basis: 'manual',
    status: 'overridden',
    alternative_sources: [],
    manual_source_url: null,
  })
  assert.equal(matchesReview(imported, 'no_source'), true)
  // The same row once the adjuster pastes the proof.
  assert.equal(
    matchesReview({ ...imported, manual_source_url: 'https://x.example/p/1' }, 'no_source'),
    false,
  )
  // Whitespace is not a link.
  assert.equal(matchesReview({ ...imported, manual_source_url: '  ' }, 'no_source'), true)
  // An engine-priced line whose comp had no store page (link_status "needed").
  assert.equal(matchesReview(line({ alternative_sources: [] }), 'no_source'), true)
  // Comps on the line ARE a source.
  assert.equal(matchesReview(line(), 'no_source'), false)
})

test('no_source never lists a receipt line or an unpriced one', () => {
  // The receipt IS the source and carries no Source Link by design. Counting
  // these would put a whole receipt batch in the panel with nothing to do.
  assert.equal(
    matchesReview(
      line({ valuation_basis: 'receipt', alternative_sources: [], manual_source_url: null }),
      'no_source',
    ),
    false,
  )
  // Unpriced rows belong to `unpriced`. A row must not appear under two names.
  assert.equal(
    matchesReview(
      line({ rcv: null, status: 'needs_manual', alternative_sources: [] }),
      'no_source',
    ),
    false,
  )
})

test('a missing field never throws — payloads arrive partial', () => {
  for (const f of REVIEW_FILTERS) {
    assert.equal(typeof matchesReview({}, f), 'boolean', f)
  }
})
