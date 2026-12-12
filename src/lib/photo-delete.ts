/**
 * DELETING CLAIM PHOTOS -- any session, processed or not.
 *
 * Until 2026-12-11 the only removal the API offered was
 * `DELETE …/staging/photos/{id}`, which reaches a photo in the ACTIVE,
 * unprocessed session and nothing else. So the Photos tab's own Delete could
 * not touch the thing the owner asked it to: on `hansen-contents`, 427 photos
 * that produced no line item, every one of them in a batch that had already
 * run. The button was correctly hidden and the note correctly said why, which
 * is not the same as an answer -- 427 photos is ~1.8 GB of storage the
 * customer pays for and cannot clear.
 *
 * `DELETE /v1/claims/{id}/photos` (ask 48) is that answer, and the rule-22
 * line moved with it: not "processed photos are permanent" but **a photo that
 * backs a line item is permanent**. The server refuses those outright
 * (`backs_line_item`), whatever the client sends -- including a photo that is
 * some item's `primary_photo_id` while its own `item_id` is null, which the
 * client cannot see and must therefore not pretend to predict. Everything else
 * on the claim -- context shots, duplicates, blurry frames, an upload nobody
 * ever processed -- is the adjuster's to clear.
 *
 * PERMANENT: the row goes and the files go with it. There is no undo.
 *
 * Everything here is pure and this module imports nothing -- the two requests
 * live in `photos.ts` with the rest of the claim-photo IO, and the retry
 * policy arrives as an argument -- so the chunking, the retry and the wording
 * of what happened can all be asserted without a server
 * (`npm run test:photos`). That is the house shape for a lib with a suite:
 * Node will not resolve `'./bulk-waves'` without its extension under
 * `--experimental-strip-types`, so one runtime import takes the whole module
 * out of the tests.
 */

export type PhotoDeleteReason = 'backs_line_item' | 'clustering'

export type PhotoDeleteAck = {
  status: string
  /** Gone. */
  deleted: number[]
  /** Already gone, or not on this claim. NOT an error -- a retry says this. */
  skipped: number[]
  /** Kept, and why. */
  refused: { photo_id: number; reason: PhotoDeleteReason }[]
}

/**
 * The contract takes 5,000 ids a call; we send 200.
 *
 * Not a server limit -- a time one. Each id is a row delete plus a storage
 * delete, and the gateway gives up at two minutes however patiently the server
 * is working (rule 21: a ~160 MB upload chunk ran past it, returned 502, and
 * the retry came back as duplicates). 200 keeps a request to a few seconds, and
 * it is also what makes the count on screen move -- one 5,000-id call would sit
 * at "Deleting 0 of 5,000" until it was all over.
 */
export const PHOTO_DELETE_CHUNK = 200

export function chunkIds(ids: readonly number[], size: number = PHOTO_DELETE_CHUNK): number[][] {
  if (size < 1) throw new Error('chunk size must be at least 1')
  const out: number[][] = []
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size))
  return out
}

export type DeleteTally = {
  deleted: number
  skipped: number
  /** Refused `backs_line_item`. */
  backing: number
  /** Refused `clustering` -- transient, worth another go. */
  clustering: number
  /** Chunks that never got an answer. */
  unreached: number
}

export function tallyDeletes(acks: readonly PhotoDeleteAck[], unreached = 0): DeleteTally {
  const t: DeleteTally = { deleted: 0, skipped: 0, backing: 0, clustering: 0, unreached }
  for (const ack of acks) {
    t.deleted += ack.deleted?.length ?? 0
    t.skipped += ack.skipped?.length ?? 0
    for (const r of ack.refused ?? []) {
      if (r.reason === 'clustering') t.clustering += 1
      else t.backing += 1
    }
  }
  return t
}

/** `fmtInt` lives in `format.ts`, which this module may not import (above). */
const int = (n: number) => new Intl.NumberFormat('en-US').format(n)
const photos = (n: number) => `${int(n)} photo${n === 1 ? '' : 's'}`

/**
 * What actually happened, in the order it matters.
 *
 * Every non-zero bucket is named. A run that deletes 400 of 427 and says only
 * "Deleted 400 photos" leaves the adjuster to work out the other 27 by
 * counting tiles, and the two reasons they survived want different next steps:
 * one is permanent, one is "try again in a minute".
 */
export function deleteSummary(t: DeleteTally, attempts = 3): string {
  const parts: string[] = []
  if (t.deleted > 0) parts.push(`Deleted ${photos(t.deleted)}.`)
  else if (t.skipped > 0 && t.backing + t.clustering + t.unreached === 0)
    parts.push('Those photos were already gone.')
  else if (t.backing + t.clustering + t.unreached === 0) parts.push('Nothing was deleted.')

  if (t.backing > 0)
    parts.push(
      `${int(t.backing)} back${t.backing === 1 ? 's' : ''} a line item and ${
        t.backing === 1 ? 'was' : 'were'
      } kept — take the photo off the line first.`,
    )
  if (t.clustering > 0)
    parts.push(
      `${int(t.clustering)} could not be deleted while Kevin is grouping that upload — try ${
        t.clustering === 1 ? 'it' : 'those'
      } again in a moment.`,
    )
  if (t.unreached > 0)
    parts.push(
      `${int(t.unreached)} ${t.unreached === 1 ? 'was' : 'were'} not reached after ${attempts} tries — select ${
        t.unreached === 1 ? 'it' : 'those'
      } and try again.`,
    )
  return parts.join(' ')
}

/**
 * Walk the chunks, one request at a time.
 *
 * Sequential on purpose: the staging bulk actions run six in flight because
 * each is one small row, whereas a chunk here is already 200 deletes of row
 * and file. Six of those at once is 1,200 storage deletes in flight, which is
 * how the write path got hundreds of 502s at concurrency 20 (see
 * `bulk-waves.ts`). Three requests for the 427 is not the slow part.
 *
 * `send` and `policy` are injected so the ordering and the retry are testable
 * without a server; PhotosPage passes `deleteClaimPhotos` bound to the claim
 * and `BULK_RETRY`, the same policy every other bulk action runs under.
 *
 * Transient failures retry, then give up and are COUNTED -- a chunk that never
 * answered must not throw away the two that did. A refusal the server means
 * (401, 403, 422) still throws, so the caller can show its words.
 */
export type RetryPolicy = { attempts: number; retryStatus: ReadonlySet<number> }

export async function runPhotoDeletes(
  ids: readonly number[],
  send: (chunk: number[]) => Promise<PhotoDeleteAck>,
  onProgress: (done: number) => void,
  policy: RetryPolicy,
): Promise<{ acks: PhotoDeleteAck[]; unreached: number }> {
  const acks: PhotoDeleteAck[] = []
  let unreached = 0
  let done = 0

  for (const chunk of chunkIds(ids)) {
    for (let tries = 1; ; tries += 1) {
      try {
        acks.push(await send(chunk))
        break
      } catch (err) {
        /* The status off the field rather than `instanceof ApiError`, which
           would mean importing `api.ts` -- see the note at the top. A network
           failure carries none and is transient either way. */
        const raw = (err as { status?: unknown } | null | undefined)?.status
        const status = typeof raw === 'number' ? raw : null
        if (status != null && !policy.retryStatus.has(status)) throw err
        if (tries >= policy.attempts) {
          unreached += chunk.length
          break
        }
        await new Promise((resolve) => setTimeout(resolve, 400 * tries))
      }
    }
    done += chunk.length
    onProgress(done)
  }

  return { acks, unreached }
}
