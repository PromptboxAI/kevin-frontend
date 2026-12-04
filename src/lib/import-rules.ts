/**
 * Written-inventory import: the rules, with no imports so they can be tested.
 *
 * Total-loss lists arrive as PDF/CSV/XLSX with no photographs. A written row
 * already IS a line item -- staging turns photos into items, so it has nothing
 * to do here. The flow is parse -> map -> preview -> import, and the FIRST
 * THREE CREATE NOTHING.
 *
 * Every rule below exists because getting it wrong costs money or invents
 * property. They are kept away from React on purpose.
 */

/** The import endpoint's hard cap. A 2,400-row file is five deliberate calls. */
export const IMPORT_CHUNK = 500

/** The preview accepts far more, because it writes nothing and calls no vendor. */
export const PREVIEW_MAX = 5000

/** Fields a column can be mapped to. `room` is deliberately its own. */
export const MAPPABLE = [
  'description',
  'room',
  'quantity',
  'category',
  'make_mfr',
  'model_number',
  'age_years',
  'rcv',
  'manual_source_url',
] as const

export type MappableField = (typeof MAPPABLE)[number]

/**
 * The ADJUSTER'S OWN PRICE, carried in the file (BACKEND-PROMPTS 28).
 *
 * A row with a unit cost lands as if the adjuster had typed it into the
 * worksheet: valuation basis manual, no comps, never searched. These fields
 * are deliberately LEFT OFF the public homeowner template -- that file is
 * filled in by the insured, and the number an insured writes beside an item
 * is what they paid or what they think it is worth, not a replacement cost.
 */
export const PRICE_FIELDS: readonly MappableField[] = ['rcv', 'manual_source_url']

export type ParsedRow = {
  index: number
  cells: string[]
  /**
   * The file is a Kevin export of THIS claim and this row is already a line on
   * it (backend, BACKEND-PROMPTS 28). Import APPENDS and never updates, so
   * importing it would duplicate the line. Optional until the parser sends it.
   */
  existing_line?: number | null
  /**
   * A section heading ("WALL ART/DÉCOR"), not property. Real exports interleave
   * these, and one priced as an item at $236.39 when a parser treated it as
   * property. FLAGGED, never dropped on our own authority.
   */
  likely_heading: boolean
  source_ref: string | null
}

export type BulkRow = {
  description: string
  room?: string | null
  quantity?: number
  category?: string | null
  make_mfr?: string | null
  model_number?: string | null
  age_years?: number | null
  /**
   * Per-unit, PRE-TAX -- the same meaning as `rcv` on override. OMITTED (never
   * null) when the row has no price: the request model forbids unknown fields,
   * so until the backend ships it an unmapped import must not carry the key.
   */
  rcv?: number
  /** Only alongside `rcv`, and only a real http(s) URL. Same omission rule. */
  manual_source_url?: string
}

/**
 * Which rows start selected.
 *
 * Headings start UNCHECKED and everything else checked. The adjuster can
 * re-include any of them: it is their list, and they decide what a row means.
 * Auto-dropping would silently delete property if the flag were ever wrong.
 */
export function initialSelection(rows: ParsedRow[]): Set<number> {
  return new Set(
    rows.filter((r) => !r.likely_heading && r.existing_line == null).map((r) => r.index),
  )
}

const cell = (row: ParsedRow, col: number | undefined): string =>
  col === undefined || col < 0 ? '' : (row.cells[col] ?? '').trim()

const num = (text: string): number | undefined => {
  const n = Number(text.replace(/[^0-9.-]/g, ''))
  return Number.isFinite(n) ? n : undefined
}

/**
 * A unit cost from a cell, or undefined.
 *
 * ZERO IS NOT A PRICE here. A Kevin export writes 0.00 for an unpriced line
 * (null -> 0.00), so a re-imported export would otherwise file every
 * `needs_manual` row as a $0.00 Manual line -- priced, and wrong. Negative and
 * unparseable cells are no price either. Rounded to cents, as money is.
 */
export function parseUnitCost(text: string): number | undefined {
  if (!/[0-9]/.test(text)) return undefined
  // "(12.50)" is accounting-negative; anything negative is not a price.
  if (/^\s*\(.*\)\s*$/.test(text)) return undefined
  const n = num(text.replace(/,/g, ''))
  if (n === undefined || n <= 0) return undefined
  return Math.round(n * 100) / 100
}

/**
 * A Source Link from a cell, or undefined. The export's Source Link cell READS
 * "Link" -- the URL is in the hyperlink -- so anything that is not an http(s)
 * URL is dropped rather than filed as a link that goes nowhere.
 */
export function parseSourceUrl(text: string): string | undefined {
  const t = text.trim()
  if (!/^https?:\/\/\S+$/i.test(t)) return undefined
  try {
    new URL(t)
    return t
  } catch {
    return undefined
  }
}

/**
 * Turn a parsed row into what the API takes, using the adjuster's mapping.
 *
 * `room` NEVER folds into the description. The description IS the search query
 * on this path -- there is no separate long-form to derive -- so a stray room
 * name changes what gets searched: "Refrigerator" and "Kitchen Refrigerator"
 * price differently.
 */
export function toBulkRow(row: ParsedRow, mapping: Partial<Record<MappableField, number>>): BulkRow {
  const qty = num(cell(row, mapping.quantity))
  const age = num(cell(row, mapping.age_years))
  const rcv = parseUnitCost(cell(row, mapping.rcv))
  // A link with no price documents nothing, so it rides only with one.
  const url = rcv === undefined ? undefined : parseSourceUrl(cell(row, mapping.manual_source_url))
  const out: BulkRow = {
    description: cell(row, mapping.description),
    room: cell(row, mapping.room) || null,
    quantity: qty !== undefined && qty >= 1 ? Math.round(qty) : 1,
    category: cell(row, mapping.category) || null,
    make_mfr: cell(row, mapping.make_mfr) || null,
    model_number: cell(row, mapping.model_number) || null,
    age_years: age !== undefined && age >= 0 ? age : null,
  }
  if (rcv !== undefined) out.rcv = rcv
  if (url !== undefined) out.manual_source_url = url
  return out
}

/** The row keeps the file's price and is never searched. */
export const hasFilePrice = (row: BulkRow): boolean => row.rcv !== undefined

/**
 * A row with nothing to search on.
 *
 * Identity columns COUNT: make and model compose into the description, so a row
 * carrying a make is not blank. This mirrors the server's validator exactly --
 * getting it wrong here means a 422 the adjuster cannot act on.
 */
export function isBlankRow(row: BulkRow): boolean {
  return (
    !(row.description || '').trim() &&
    !(row.make_mfr || '').trim() &&
    !(row.model_number || '').trim()
  )
}

export type SourceLinkCheck = {
  /** The adjuster mapped a column to Source link. */
  mapped: boolean
  /** Cells that are a real http(s) URL and will be imported. */
  usable: number
  /** Cells holding something that is NOT a URL, and will be dropped. */
  notUrl: number
  /** The commonest of those, to quote back. */
  sample: string | null
}

/**
 * What the mapped Source-link column actually holds.
 *
 * THIS EXISTS BECAUSE THE DROP WAS SILENT. 2026-12-04: a 697-row inventory
 * imported with the Link column mapped and not one link landed. The file was a
 * Google Sheet downloaded as CSV, and **a CSV cannot carry a hyperlink** -- the
 * cells held the display text "Link" 663 times and no address anywhere. Nothing
 * was wrong with the mapping; the URLs never left the spreadsheet. But the
 * preview said nothing, so the only way to find out was to import 697 rows and
 * read the worksheet, and the only way back was 697 deletes.
 *
 * A .xlsx keeps the hyperlink and the parser reads its target, so the fix is a
 * different download -- which is worth saying BEFORE the import, not after.
 */
export function checkSourceLinks(
  rows: ParsedRow[],
  mapping: Partial<Record<MappableField, number>>,
): SourceLinkCheck {
  const col = mapping.manual_source_url
  if (col === undefined || col < 0) return { mapped: false, usable: 0, notUrl: 0, sample: null }
  let usable = 0
  const others = new Map<string, number>()
  for (const row of rows) {
    const text = cell(row, col)
    if (!text) continue
    if (parseSourceUrl(text)) usable += 1
    else others.set(text, (others.get(text) ?? 0) + 1)
  }
  let notUrl = 0
  let sample: string | null = null
  let best = 0
  for (const [text, n] of others) {
    notUrl += n
    if (n > best) {
      best = n
      sample = text
    }
  }
  return { mapped: true, usable, notUrl, sample }
}

export type ImportGuard = { ok: true } | { ok: false; reason: 'nothing_selected' }

/**
 * The only thing that can stop an import: nothing picked.
 *
 * It USED TO ALSO BLOCK on a blank row with price:true, because that exact
 * combination 422s at the server. Removed 2026-12-04, owner: "there is nothing
 * to untick. we just ignore them and move on." The block was a dead end --
 * on a 697-row file it named neither which rows were blank nor any way to act
 * on them, and the escape it offered (untick the pricing box) would have
 * imported every priceable row unpriced to get two placeholders in. The server
 * still refuses the combination, so the client stopped SENDING it instead:
 * see planImportPasses.
 */
export function guardImport(rows: BulkRow[]): ImportGuard {
  return rows.length === 0 ? { ok: false, reason: 'nothing_selected' } : { ok: true }
}

/**
 * Rows with nothing to search on, by position in `rows`.
 *
 * A row with its own price needs no search, so it is not blank to the pricer.
 */
export function blankRowIndexes(rows: BulkRow[]): number[] {
  return rows.map((r, i) => (isBlankRow(r) && !hasFilePrice(r) ? i : -1)).filter((i) => i >= 0)
}

/** Split into calls the API will accept. */
export function planImportChunks<T>(rows: T[], size = IMPORT_CHUNK): T[][] {
  const out: T[][] = []
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size))
  return out
}

export type ImportPass = { rows: BulkRow[]; price: boolean }

/**
 * The calls an import becomes: chunked, and SPLIT BY WHETHER A ROW CAN BE
 * SEARCHED.
 *
 * `price` is a property of the REQUEST, not of a row, and the server 422s a
 * blank row inside a priced request. So the rows that can be searched go in
 * priced calls and the blank ones follow in an unpriced call. Both land: a
 * blank line is a legal, editable placeholder (rule 12), it is free (the
 * allowance is charged the first time Kevin PRICES an item, rule 9c as
 * amended 2026-12-03), and dropping it would delete a row the adjuster
 * deliberately kept.
 *
 * PRICED PASSES GO FIRST. A truncated chunk stops the run, and if that
 * happens the allowance should have gone to real property rather than to
 * placeholders.
 *
 * Order WITHIN each pass is the adjuster's order, because line numbering comes
 * off the order rows are created in.
 */
export function planImportPasses(
  rows: BulkRow[],
  price: boolean,
  size = IMPORT_CHUNK,
): ImportPass[] {
  if (!price) return planImportChunks(rows, size).map((chunk) => ({ rows: chunk, price: false }))
  const blanks = new Set(blankRowIndexes(rows))
  if (blanks.size === 0) {
    return planImportChunks(rows, size).map((chunk) => ({ rows: chunk, price: true }))
  }
  const searchable = rows.filter((_, i) => !blanks.has(i))
  const placeholders = rows.filter((_, i) => blanks.has(i))
  return [
    ...planImportChunks(searchable, size).map((chunk) => ({ rows: chunk, price: true })),
    ...planImportChunks(placeholders, size).map((chunk) => ({ rows: chunk, price: false })),
  ]
}

export type ImportProgress = {
  /** Chunks fully acknowledged by the server. */
  chunksDone: number
  chunksTotal: number
  created: number
  /** Where to restart. */
  nextChunk: number
}

/**
 * Resume from the FAILED chunk, never from the beginning.
 *
 * Re-running chunk 1 of 5 would create its 500 line items a second time, and a
 * duplicate line is a real money error. The server has no idempotency key on
 * this route, so the client owns not repeating itself.
 */
export function resumeFrom(progress: ImportProgress): number {
  return Math.max(0, Math.min(progress.chunksDone, progress.chunksTotal))
}

/**
 * What to tell the adjuster before they spend.
 *
 * SEARCHES, not rows: each priced item costs a comp search PLUS a merchant-link
 * resolution, so a 300-row file is roughly 600 searches. Quoting the row count
 * understates the spend by half.
 */
export function confirmSpend(
  estimatedSearches: number,
  priceable: number,
  filePriced = 0,
): string {
  const kept = filePriced
    ? `${filePriced.toLocaleString()} ${filePriced === 1 ? 'row keeps' : 'rows keep'} your price. `
    : ''
  if (priceable === 0) return `${kept}No rows will be searched. Nothing will be spent.`
  return `${kept}Pricing ${priceable.toLocaleString()} ${
    priceable === 1 ? 'row' : 'rows'
  } — about ${estimatedSearches.toLocaleString()} vendor ${
    estimatedSearches === 1 ? 'search' : 'searches'
  }.`
}

/**
 * A file bigger than the quota allows.
 *
 * The preview REPORTS this rather than refusing: it creates nothing and spends
 * nothing, and refusing to dry-run a file because the real run would not fit
 * withholds the one diagnostic that explains the problem.
 */
export function truncationWarning(
  wouldTruncate: boolean,
  wouldDrop: number,
  totalRows: number,
): string | null {
  if (!wouldTruncate) return null
  /*
   * LEAD WITH THE NUMBER THAT LANDS. "Stops 290 rows short" tells you what
   * you lose and leaves you to work out what you get, next to a button that
   * used to offer all 697 -- and the number on the button is the last one
   * read before clicking. Rule 9c permits truncation ONLY because it is
   * never silent, which means the count has to agree everywhere it appears.
   */
  const willImport = Math.max(0, totalRows - wouldDrop)
  return `Your allowance covers ${willImport.toLocaleString()} of these ${totalRows.toLocaleString()} rows. The other ${wouldDrop.toLocaleString()} ${
    wouldDrop === 1 ? 'stays' : 'stay'
  } in your file — add credits and re-import to bring ${wouldDrop === 1 ? 'it' : 'them'} in. Deleting a line does not give the allowance back, so the count is of rows produced.`
}
