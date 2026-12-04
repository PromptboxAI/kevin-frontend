/**
 * Reading a paged list without paying for every page in sequence.
 *
 * Both of the claim-wide fetchers (`fetchAllClaimItems`, `fetchAllClaimPhotos`)
 * had the same shape: get page 1, then `await` page 2, then page 3, one at a
 * time. Correct, and it scales badly in exactly the place it matters. Measured
 * on a live 2,250-photo / 1,600-item total loss: the Photos tab made 21
 * sequential requests and took **4.9s** before the grid painted, of which
 * 4.6s was round-trip latency -- the slowest single request was 340ms, so
 * nothing was slow except the waiting.
 *
 * The first page tells you `count`, which tells you exactly how many pages
 * there are. Everything after page 1 can therefore go out at once. Bounded,
 * because "at once" for a 3,000-line estate is thirty sockets and a rate
 * limit, and ordered, because a worksheet whose rows arrive in completion
 * order is not a worksheet.
 */

/**
 * Six, the same ceiling the staging uploader and the bulk photo promote use.
 * Enough to collapse the waiting; small enough that a big claim does not look
 * like an attack.
 */
export const PAGE_CONCURRENCY = 6

/**
 * Fetch `n` pages in parallel, at most `limit` in flight, in index order.
 *
 * Results come back positionally, NOT in completion order -- `out[i]` is
 * always the answer to `get(i)`. A rejection propagates: a partially-read
 * claim that looks complete is the failure mode this whole file exists to
 * prevent, so it must not be swallowed here.
 */
export async function fetchPages<T>(
  n: number,
  get: (index: number) => Promise<T>,
  limit: number = PAGE_CONCURRENCY,
): Promise<T[]> {
  if (n <= 0) return []
  const out = new Array<T>(n)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, n) }, async () => {
    for (;;) {
      const i = next
      next += 1
      if (i >= n) return
      out[i] = await get(i)
    }
  })
  await Promise.all(workers)
  return out
}

/**
 * How many pages of `size` cover `count`, never more than `max`.
 *
 * The cap is a guard against a server reporting a `count` it cannot serve, not
 * a product limit -- see each caller for the number and why.
 */
export function pageCount(count: number, size: number, max: number): number {
  if (count <= 0 || size <= 0) return 0
  return Math.min(Math.ceil(count / size), max)
}
