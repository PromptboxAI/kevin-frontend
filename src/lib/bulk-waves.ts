/**
 * One-request-per-item bulk actions, run in bounded waves.
 *
 * Three screens need this and all three got it wrong in a different direction
 * before it was one function:
 *
 *   - staging **Delete** stopped the entire batch at the first throw. At 470
 *     sets a hiccup is near-certain, and on 2026-12-10 it moved ten sets per
 *     click for as long as anyone kept clicking: the failed run left the grid
 *     stale, so the retry re-sent ids that were already gone and took a 404 on
 *     its first wave.
 *   - staging **Exclude** had no throttle at all -- one `.mutate` per set from
 *     a bare `for` loop, so a 274-set selection opened 274 simultaneous writes
 *     against a backend that returns `502 Server disconnected` at a
 *     concurrency of 20 and rate-limits at 120 a minute.
 *   - the Photos tab had no bulk delete to get wrong yet. It does now, and it
 *     starts here rather than growing its own third variant.
 */

/** In flight at once. The house limit: 20 earned hundreds of 502s on 2026-12-06. */
export const BULK_CONCURRENCY = 6

/**
 * Worth another go rather than abandoning the batch. The API has spent minutes
 * at a time accepting connections without answering them (BACKEND-PROMPTS 47),
 * which is a wait, not a refusal.
 */
export const BULK_RETRY_STATUS = new Set([408, 425, 429, 500, 502, 503, 504])

/** Attempts per item, the first included. */
export const BULK_ATTEMPTS = 3

/**
 * The HTTP status behind a thrown error, or null when there is none.
 *
 * Reads the field rather than testing `instanceof ApiError`, so that the one
 * shared retry policy carries no IO with it: `api.ts` reaches `env` and
 * Supabase at module load, and importing it is what would keep this file --
 * and `photo-delete.ts`, which reuses the policy -- out of the node suites
 * (`npm run test:photos`). `ApiError` carries `status`; a network failure
 * carries nothing, and counts as transient either way.
 */
export function errStatus(err: unknown): number | null {
  const status = (err as { status?: unknown } | null | undefined)?.status
  return typeof status === 'number' ? status : null
}

/**
 * The policy as one value, for a runner that cannot import this module.
 *
 * `photo-delete.ts` is leaf-pure by house rule -- every lib with a node suite
 * is, because Node will not resolve an extensionless specifier under
 * `--experimental-strip-types` -- so it takes the policy as an argument rather
 * than keeping a second copy of the status set that would then drift.
 */
export const BULK_RETRY = { attempts: BULK_ATTEMPTS, retryStatus: BULK_RETRY_STATUS }

/**
 * Run `job` over every item, `BULK_CONCURRENCY` at a time, reporting progress
 * after each wave. Resolves with the number that never succeeded.
 *
 * Per item:
 *   - **404 is success.** The goal state is "this is not here", and a retry
 *     that re-sends already-dead ids is exactly how the delete loop above fed
 *     itself.
 *   - **transient** statuses retry with a linear backoff, then count as stuck
 *     so the caller can report them instead of implying the work is done.
 *   - **anything else** (401/403/409/422) is a real refusal and still throws,
 *     so the caller stops and says why rather than hammering 400 more times.
 */
export async function runBulkWaves<T>(
  items: readonly T[],
  job: (item: T) => Promise<unknown>,
  onProgress: (done: number) => void,
): Promise<number> {
  let stuck = 0
  const attempt = async (item: T) => {
    for (let tries = 1; ; tries += 1) {
      try {
        await job(item)
        return
      } catch (err) {
        const status = errStatus(err)
        if (status === 404) return
        if (status != null && !BULK_RETRY_STATUS.has(status)) throw err
        if (tries >= BULK_ATTEMPTS) {
          stuck += 1
          return
        }
        await new Promise((resolve) => setTimeout(resolve, 400 * tries))
      }
    }
  }
  for (let i = 0; i < items.length; i += BULK_CONCURRENCY) {
    const wave = items.slice(i, i + BULK_CONCURRENCY)
    await Promise.all(wave.map(attempt))
    onProgress(Math.min(i + wave.length, items.length))
  }
  return stuck
}
