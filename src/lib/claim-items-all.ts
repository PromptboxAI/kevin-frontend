import { api } from './api'
import { fetchPages, pageCount } from './paged'
import type { ClaimItemListResponse } from './types'

/**
 * Every line item on a claim, paged.
 *
 * ⚠️ `limit` IS CAPPED AT 100 BY THE SERVER. `CLAIM_LIST_MAX_LIMIT` in
 * main.py clamps it (`limit = max(1, min(limit, CLAIM_LIST_MAX_LIMIT))`), and
 * it does so SILENTLY — the response looks like a complete one, with a `count`
 * that tells the truth and an `items` array that does not.
 *
 * Three screens asked for `limit=500` and believed they had everything:
 *
 * - the Photos tab, whose line-number map is built only when every item is
 *   present, so on a 161-item claim it was empty — every tile fell back to
 *   "Photo 6237" and the grid could not be sorted into worksheet order;
 * - the claim Overview, whose rollups were computed over the first 100 rows;
 * - the Recovery screen, which filters priced lines for a holdback figure.
 *
 * The last one is the reason this is a shared helper rather than three fixes:
 * a money figure quietly computed over the first hundred of a hundred and
 * sixty-one lines is wrong in a way nobody would spot by looking at it.
 *
 * All three share the query key `['claim-items-flat', claimId]`, so they share
 * one cache entry and whichever mounted first decided what the others saw.
 * One fetcher means that no longer matters.
 */

/** The server's own cap. Asking for more is silently reduced to this. */
export const CLAIM_ITEMS_PAGE = 100

/**
 * 20,000 lines. RAISED FROM 30 PAGES (3,000 lines) ON 2026-12-04, because a
 * live total loss was at 1,600 lines and still ingesting -- over half way to
 * a ceiling that truncates SILENTLY as far as this function is concerned.
 * Rule 9 puts an estate in the hundreds to thousands, so 3,000 was never the
 * headroom it looked like.
 *
 * The bound is a guard against a server reporting a `count` it cannot serve,
 * not a product limit; the real protection is the short-page check below,
 * which stops as soon as the server runs out whatever `count` claimed.
 * Callers that must not quietly under-report compare `items.length` with
 * `count` and say so (the export screen prints "Checked the first N of M").
 */
export const CLAIM_ITEMS_MAX_PAGES = 200

export async function fetchAllClaimItems(claimId: string): Promise<ClaimItemListResponse> {
  const url = (offset: number) =>
    `/v1/claim_items?claim_id=${encodeURIComponent(claimId)}&limit=${CLAIM_ITEMS_PAGE}` +
    (offset ? `&offset=${offset}` : '')

  const first = await api.get<ClaimItemListResponse>(url(0))
  const items = [...first.items]
  if (items.length >= first.count) return first

  /*
   * Page 1 told us `count`, so the rest go out together rather than one
   * after another -- 16 sequential pages was 3.5s of pure waiting on a
   * 1,600-line claim. Bounded and ORDER-PRESERVING: line numbering comes off
   * this array, so completion order would renumber the worksheet.
   */
  const pages = pageCount(first.count, CLAIM_ITEMS_PAGE, CLAIM_ITEMS_MAX_PAGES)
  const rest = await fetchPages(pages - 1, (i) =>
    api.get<ClaimItemListResponse>(url((i + 1) * CLAIM_ITEMS_PAGE)),
  )

  for (const next of rest) {
    // A short or empty page means the server has no more to give, whatever
    // `count` claimed -- and everything after it is the same emptiness, so
    // appending past it would reorder nothing but waste the scan.
    if (next.items.length === 0) break
    items.push(...next.items)
  }

  return { ...first, items }
}
