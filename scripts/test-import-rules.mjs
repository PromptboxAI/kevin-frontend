// Written-inventory import (FRONTEND.md §5d, BACKEND-PROMPTS 28): the rules, asserted.
//
//   npm run test:import
//
// Lives in scripts/ for the same reason as test-receipt-rules.mjs: the app
// tsconfig would reject a node:test file under src/.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  confirmSpend,
  guardImport,
  initialSelection,
  parseSourceUrl,
  parseUnitCost,
  toBulkRow,
} from '../src/lib/import-rules.ts'

const row = (cells, extra = {}) => ({ index: 0, cells, likely_heading: false, source_ref: null, ...extra })

test('a unit cost parses from currency text and rounds to cents', () => {
  assert.equal(parseUnitCost('$1,299.00'), 1299)
  assert.equal(parseUnitCost('449.999'), 450)
  assert.equal(parseUnitCost(' 14.99 '), 14.99)
})

test('zero, negative, blank and words are NOT a price', () => {
  // A Kevin export writes 0.00 for an unpriced line.
  for (const t of ['0', '0.00', '$0.00', '-5', '(12.50)', '', 'TBD', 'n/a']) {
    assert.equal(parseUnitCost(t), undefined, t)
  }
})

test('a source link must be a real http(s) URL; the export cell text "Link" is not', () => {
  assert.equal(parseSourceUrl('https://store.example/p/1'), 'https://store.example/p/1')
  assert.equal(parseSourceUrl('Link'), undefined)
  assert.equal(parseSourceUrl('www.store.example'), undefined)
  assert.equal(parseSourceUrl('javascript:alert(1)'), undefined)
})

test('price keys are OMITTED, never null, when a row has no price', () => {
  // The request model forbids unknown keys: a null would 422 every import
  // until the backend ships the field.
  const out = toBulkRow(row(['Sofa', '0.00', 'Link']), { description: 0, rcv: 1, manual_source_url: 2 })
  assert.equal('rcv' in out, false)
  assert.equal('manual_source_url' in out, false)
})

test('a priced row carries rcv, and its link only alongside a price', () => {
  const m = { description: 0, rcv: 1, manual_source_url: 2 }
  const priced = toBulkRow(row(['Table', '$1,299', 'https://s.example/t']), m)
  assert.equal(priced.rcv, 1299)
  assert.equal(priced.manual_source_url, 'https://s.example/t')
  const linkOnly = toBulkRow(row(['Table', '', 'https://s.example/t']), m)
  assert.equal('manual_source_url' in linkOnly, false)
})

test('a blank row WITH a price passes the priced-import guard', () => {
  const blankPriced = { description: '', rcv: 40 }
  const blank = { description: '' }
  assert.deepEqual(guardImport([blankPriced], true), { ok: true })
  assert.deepEqual(guardImport([blankPriced, blank], true), {
    ok: false,
    reason: 'blank_rows_priced',
    rows: [1],
  })
})

test('headings and lines already on the claim start unticked', () => {
  const sel = initialSelection([
    row(['Sofa'], { index: 0 }),
    row(['KITCHEN'], { index: 1, likely_heading: true }),
    row(['Fridge'], { index: 2, existing_line: 3 }),
    row(['Lamp'], { index: 3, existing_line: null }),
  ])
  assert.deepEqual([...sel].sort(), [0, 3])
})

test('the spend line names the kept prices and counts searches for the rest only', () => {
  assert.equal(confirmSpend(0, 0, 2), '2 rows keep your price. No rows will be searched. Nothing will be spent.')
  assert.equal(confirmSpend(10, 5, 1), '1 row keeps your price. Pricing 5 rows — about 10 vendor searches.')
  assert.equal(confirmSpend(10, 5), 'Pricing 5 rows — about 10 vendor searches.')
})
