/**
 * The "before you send it" checks, in ONE place.
 *
 * The export page counts rows that need a look — unpriced, no model number, no
 * content class — and its Review buttons send the adjuster to the worksheet to
 * fix them. They used to land on line 1 of the whole claim, which on a 263-row
 * inventory means "2 lines need a class" followed by hunting for two rows
 * among two hundred and sixty-three.
 *
 * So the predicates live here and both screens read them. The export page
 * counts with them and links with the name; the worksheet filters with the
 * same function. A count that disagreed with the rows it filtered to would be
 * worse than the dead end it replaced — someone would stop trusting the panel.
 *
 * Import-free so it compiles and runs standalone under node for its tests.
 */

export type ReviewFilter =
  | ''
  | 'unpriced'
  | 'no_model'
  | 'no_class'
  | 'no_desc'
  | 'no_source'

export const REVIEW_FILTERS: Exclude<ReviewFilter, ''>[] = [
  'unpriced',
  'no_model',
  'no_class',
  'no_desc',
  'no_source',
]

/** What the worksheet's chip says it is showing. */
export const REVIEW_LABEL: Record<Exclude<ReviewFilter, ''>, string> = {
  unpriced: 'Unpriced',
  no_model: 'No model number',
  no_class: 'No content class',
  no_desc: 'Needs a description',
  no_source: 'Priced, no source',
}

type ReviewableItem = {
  rcv?: number | null
  status?: string | null
  model_number?: string | null
  category?: string | null
  description?: string | null
  /** The adjuster's own proof link. */
  manual_source_url?: string | null
  /** The engine's comps; any of them is a source for the line. */
  alternative_sources?: unknown[] | null
  /** `receipt` lines are documented BY the receipt and need no link. */
  valuation_basis?: string | null
}

export function isReviewFilter(value: string | null | undefined): value is Exclude<
  ReviewFilter,
  ''
> {
  return !!value && (REVIEW_FILTERS as string[]).includes(value)
}

/**
 * Does this line need the look that `filter` names?
 *
 * `unpriced` deliberately tests BOTH a null price and `needs_manual`, matching
 * the export panel exactly: a line the adjuster already hand-priced is not
 * unpriced, and a `needs_manual` line that somehow carries a price is not
 * either. An empty filter matches everything, so callers can pass state
 * straight through.
 */
export function matchesReview(item: ReviewableItem, filter: ReviewFilter): boolean {
  switch (filter) {
    case 'unpriced':
      return item.rcv == null && item.status === 'needs_manual'
    case 'no_model':
      return !item.model_number?.trim()
    case 'no_class':
      return !item.category
    case 'no_desc':
      return !(item.description ?? '').trim()
    /*
     * A PRICE WITH NOTHING BEHIND IT.
     *
     * Two ways a line gets here and both need the same thing done. A written
     * inventory imported with its own prices and no usable link column lands
     * hand-priced with no source at all (2026-12-04: 697 rows, and finding
     * them meant reading the worksheet). And an engine-priced line whose
     * chosen comp has no store page comes back `link_status: "needed"` with
     * `source_link` null. Either way the adjuster pastes a link, or re-prices.
     *
     * RECEIPT LINES ARE NOT IN THIS LIST. The receipt IS the source and
     * deliberately carries no Source Link (contract 5e) -- counting them would
     * put every line from a receipt batch in front of the adjuster with
     * nothing to do about any of them, which is how a review panel stops
     * being read. Unpriced lines are not here either: they are `unpriced`, and
     * a row must not appear twice under two names.
     */
    case 'no_source':
      return (
        item.rcv != null &&
        item.status !== 'needs_manual' &&
        item.valuation_basis !== 'receipt' &&
        !item.manual_source_url?.trim() &&
        (item.alternative_sources ?? []).length === 0
      )
    default:
      return true
  }
}

/** The worksheet route with a review filter applied, for the export's links. */
export function reviewHref(claimId: string, filter: Exclude<ReviewFilter, ''>): string {
  return `/claims/${encodeURIComponent(claimId)}?review=${filter}`
}
