/**
 * Turning photos that back nothing into worksheet lines, in bulk.
 *
 * The single-photo version of this lives in the Photos tab's detail panel and
 * is the same three steps in the same order. This module exists because doing
 * it 300 times is not the same job as doing it once: the order of the steps
 * has to survive a failure halfway through, the server caps a create at 500
 * rows, and the adjuster needs to be told what actually happened rather than
 * "done".
 *
 * Everything here is pure. The IO lives in PhotosPage, so the ordering rules
 * below can be asserted without a server (`npm run test:photos`).
 */

import type { ClaimPhoto } from './photo-rules'

/**
 * `BulkItemsRequest.items` is capped at 500 server-side, deliberately: a
 * total-loss inventory runs to thousands of rows and the cap forces the caller
 * to page through on purpose. Blank rows are free (see `promoteCostNote`), so
 * the cap here is only about request size.
 */
export const PROMOTE_CHUNK = 500

/**
 * How many attaches run at once.
 *
 * There is no bulk attach route -- `POST /claim_items/{id}/photos` takes a
 * list of photos for ONE row, and these are one photo each for N rows -- so N
 * rows cost N requests whatever we do. Sequential, 300 photos is several
 * minutes of staring at a progress line. Unbounded, it is 300 sockets and a
 * rate limit. Six is the same ceiling the staging uploader settled on.
 */
export const ATTACH_CONCURRENCY = 6

/**
 * The photos this action can act on: the ones backing no line.
 *
 * NOT `bucketOf(p) === 'pending'`. A photo in the `idle` bucket -- unlinked
 * from a row, or its set promoted to nothing -- is equally promotable, and an
 * adjuster who filters to "Backing nothing" and hits select-all means those.
 * The one photo that must never be promoted is one that already backs a line,
 * because that is how you get two worksheet rows for one object (rule 1).
 */
export function promotablePhotos(photos: readonly ClaimPhoto[]): ClaimPhoto[] {
  return photos.filter((p) => p.item_id == null)
}

export function chunkPhotos<T>(xs: readonly T[], size: number = PROMOTE_CHUNK): T[][] {
  if (size < 1) throw new Error('chunk size must be at least 1')
  const out: T[][] = []
  for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size))
  return out
}

type GroupLike = { group_key: string; kind: string; photos: { id: number }[] }

/**
 * The staging sets to exclude BEFORE any row is created.
 *
 * A set still marked `item` in an unprocessed session will promote its photos
 * again when that session runs, and two line items for one photo is a
 * double-count on a carrier-facing document. Excluding first means a failure
 * halfway leaves an excluded set -- visible in staging, reversible in one
 * click -- rather than a photo silently queued to be promoted twice.
 *
 * Distinct keys only: a set holding eight selected photos is one PATCH, not
 * eight. Sets already `context` or `duplicate` are left alone -- they promote
 * to nothing, so there is nothing to guard against.
 *
 * NOTE the whole set goes, including members the adjuster did not select.
 * That is the existing single-photo behaviour and it is the safe direction:
 * the alternative is leaving a live set that re-promotes the photos we just
 * made rows for. Unselected members stay on the claim and stay promotable
 * from this same screen.
 */
export function groupsToExclude(
  groups: readonly GroupLike[],
  photoIds: ReadonlySet<number>,
): string[] {
  const keys: string[] = []
  const seen = new Set<string>()
  for (const g of groups) {
    if (g.kind !== 'item') continue
    if (seen.has(g.group_key)) continue
    if (!g.photos.some((p) => photoIds.has(p.id))) continue
    seen.add(g.group_key)
    keys.push(g.group_key)
  }
  return keys
}

/**
 * Pair the rows the server created with the photos they were created for.
 *
 * `item_ids` comes back in the order sent (the line-number trigger numbers one
 * insert in list order), so index i is photo i. This is still checked rather
 * than assumed: a short array would otherwise attach photo 300's picture to
 * photo 250's row, and a silently mis-paired worksheet is far worse than a
 * refusal. Blank rows are free and the backend never truncates free rows, so
 * a short answer means something unexpected happened and the caller stops.
 */
export function pairRows<T>(photos: readonly T[], rowIds: readonly number[]) {
  const n = Math.min(photos.length, rowIds.length)
  const pairs: { photo: T; rowId: number }[] = []
  for (let i = 0; i < n; i += 1) pairs.push({ photo: photos[i], rowId: rowIds[i] })
  return { pairs, short: rowIds.length < photos.length }
}

/** Run `fn` over `xs`, at most `limit` at a time, in order of completion. */
export async function mapLimit<T>(
  xs: readonly T[],
  limit: number,
  fn: (x: T) => Promise<void>,
): Promise<void> {
  let next = 0
  const workers = Array.from({ length: Math.max(1, Math.min(limit, xs.length)) }, async () => {
    for (;;) {
      const i = next
      next += 1
      if (i >= xs.length) return
      await fn(xs[i])
    }
  })
  await Promise.all(workers)
}

/**
 * Above this many, the button asks first.
 *
 * Not a gate on readiness -- Kevin never has those (rule 16) -- but on an
 * accident. "Select all" on a real claim can be 1,300 photos, the button then
 * reads "Make 1,300 line items", and one stray click creates 1,300 worksheet
 * rows that there is no bulk way to remove. Promoting a dozen is a normal
 * edit; promoting a thousand is a decision, and it costs one extra click to
 * tell them apart.
 */
export const BULK_CONFIRM_AT = 50

export function needsConfirm(n: number): boolean {
  return n > BULK_CONFIRM_AT
}

export type PromoteOutcome = {
  /** Rows created AND given their photo. */
  done: number
  /** Rows created whose photo would not attach. The row exists and is blank. */
  orphanRows: number
  /** Selected photos never reached, because the run stopped. */
  skipped: number
}

/**
 * What to tell the adjuster afterwards, in one sentence.
 *
 * An orphan row is the awkward case and it gets said out loud: the line is on
 * the worksheet with no picture on it. Silence there would leave blank rows an
 * adjuster cannot account for, and rule 16 says Kevin surfaces what needs
 * attention rather than hiding it.
 */
export function promoteSummary(o: PromoteOutcome): string {
  const line = (n: number) => `${n.toLocaleString()} line${n === 1 ? '' : 's'}`
  if (o.done === 0 && o.orphanRows === 0) return 'Nothing was created.'
  const parts = [`Created ${line(o.done)} on the worksheet.`]
  if (o.orphanRows > 0) {
    parts.push(
      `${line(o.orphanRows)} ${o.orphanRows === 1 ? 'was' : 'were'} created but the photo would not attach — ` +
        `${o.orphanRows === 1 ? 'it is' : 'they are'} blank, and the ${o.orphanRows === 1 ? 'photo is' : 'photos are'} still on the claim.`,
    )
  }
  if (o.skipped > 0) {
    parts.push(`${o.skipped.toLocaleString()} were not reached — select them again to retry.`)
  }
  return parts.join(' ')
}

/**
 * What the action costs, stated before it runs.
 *
 * NOTHING, and that is not a guess: the backend charges the allowance the
 * first time Kevin PRICES an item (rule 9c as amended 2026-12-03), and a
 * placeholder row has no description to search on, so `_bulk_chargeable` is
 * false for every row this creates. The cost lands later, once per line, when
 * the adjuster describes it and prices it.
 *
 * Said on the button's own panel because the opposite assumption is the
 * expensive one: an adjuster who thinks 300 lines costs 300 items will not
 * press it, and will leave 300 photos off the export instead.
 */
export const promoteCostNote =
  'Creating the lines is free — Kevin only charges your allowance when it prices an item, and each of these is priced once, when you fill it in.'
