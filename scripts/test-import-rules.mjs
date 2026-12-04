// Written-inventory import (FRONTEND.md §5d, BACKEND-PROMPTS 28): the rules, asserted.
//
//   npm run test:import
//
// Lives in scripts/ for the same reason as test-receipt-rules.mjs: the app
// tsconfig would reject a node:test file under src/.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  blankRowIndexes,
  checkSourceLinks,
  confirmSpend,
  guardImport,
  initialSelection,
  planImportPasses,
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

test('only an empty selection stops an import', () => {
  // A blank row no longer blocks: it rides in an UNPRICED call instead.
  assert.deepEqual(guardImport([]), { ok: false, reason: 'nothing_selected' })
  assert.deepEqual(guardImport([{ description: '' }]), { ok: true })
})

test('a row is blank to the pricer only with no identity AND no price of its own', () => {
  assert.deepEqual(
    blankRowIndexes([
      { description: 'Sofa' },
      { description: '', rcv: 40 },
      { description: '' },
      { description: '', make_mfr: 'Sony' },
      { description: '  ', model_number: '' },
    ]),
    [2, 4],
  )
})

test('blank rows ride in an unpriced call rather than blocking the import', () => {
  const rows = [
    { description: 'Sofa' },
    { description: '' },
    { description: 'Lamp' },
    { description: '', rcv: 40 },
  ]
  // Priced pass FIRST, so a truncation spends the allowance on real property.
  assert.deepEqual(planImportPasses(rows, true), [
    { rows: [rows[0], rows[2], rows[3]], price: true },
    { rows: [rows[1]], price: false },
  ])
  // Nothing blank: one pass, and no pointless empty second call.
  assert.deepEqual(planImportPasses([rows[0]], true), [{ rows: [rows[0]], price: true }])
  // Unpriced imports never split -- the server takes a blank row happily.
  assert.deepEqual(planImportPasses(rows, false), [{ rows, price: false }])
  assert.deepEqual(planImportPasses([], true), [])
})

test('each pass is chunked to the API cap, priced ones before the placeholders', () => {
  const rows = Array.from({ length: 1201 }, (_, i) => ({
    description: i % 300 === 0 ? '' : `Item ${i}`,
  }))
  const passes = planImportPasses(rows, true, 500)
  assert.deepEqual(
    passes.map((p) => [p.rows.length, p.price]),
    [
      [500, true],
      [500, true],
      [196, true],
      [5, false],
    ],
  )
  // Every row lands exactly once, and in the adjuster's order within a pass.
  assert.equal(passes.reduce((n, p) => n + p.rows.length, 0), rows.length)
  assert.deepEqual(
    passes.flatMap((p) => p.rows.map((r) => r.description)).sort(),
    rows.map((r) => r.description).sort(),
  )
})

test('a Source-link column holding display text is reported, not silently dropped', () => {
  // The real failure, 2026-12-04: a Google Sheet downloaded as CSV. The Link
  // column held the word "Link" 663 times -- the addresses stayed in the
  // spreadsheet, because a CSV cannot carry a hyperlink. 697 rows imported
  // with no links and nothing said so.
  const m = { description: 3, rcv: 7, manual_source_url: 15 }
  const cells = (desc, link) => {
    const c = new Array(16).fill('')
    c[3] = desc
    c[7] = '202.50'
    c[15] = link
    return row(c)
  }
  const all = checkSourceLinks(
    [cells('Air purifier', 'Link'), cells('Dehumidifier', 'Link'), cells('Fan', '')],
    m,
  )
  assert.deepEqual(all, { mapped: true, usable: 0, notUrl: 2, sample: 'Link' })

  // A mixed column still imports what it can, and says what it cannot.
  const mixed = checkSourceLinks(
    [cells('Air purifier', 'https://a.example/p/1'), cells('Fan', 'see sheet')],
    m,
  )
  assert.deepEqual(mixed, { mapped: true, usable: 1, notUrl: 1, sample: 'see sheet' })

  // Nothing mapped is not a problem to report.
  assert.deepEqual(checkSourceLinks([cells('Fan', 'Link')], { description: 3 }), {
    mapped: false,
    usable: 0,
    notUrl: 0,
    sample: null,
  })
  // An all-URL column is quiet.
  assert.deepEqual(checkSourceLinks([cells('Fan', 'https://a.example/p/2')], m).notUrl, 0)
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
