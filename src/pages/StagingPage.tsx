import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import Alert from '../components/Alert'
import AppHeader from '../components/AppHeader'
import Badge from '../components/Badge'
import { I, Icon } from '../components/Icon'
import { ApiError, api } from '../lib/api'
import { fmtInt } from '../lib/format'
import { SET_LABEL, conflictCopy, deleteConflictCopy } from '../lib/staging-copy'
import {
  NOTE_MAX,
  clusterRemainder,
  deleteStagingPhoto,
  getStaging,
  isActionable,
  mergeGroups,
  needsRescueNote,
  hasPricingNote,
  authoredNotesLostOnMerge,
  authoredNoteLostOnSplit,
  orderGroups,
  pendingPhotos,
  photoFilenames,
  processStaging,
  reclassifyGroup,
  runCluster,
  setGroupNote,
  ungroup,
} from '../lib/staging'
import type { GroupKind, StagingGroup, StagingPhoto, StagingSessionFull } from '../lib/staging'
import { groupingDetail, nextGroupingPercent } from '../lib/staging-rules'
import { useThumb } from '../lib/thumbnails'
import type { ClaimSummary } from '../lib/types'
import type { ProcessingRun } from './ProcessingPage'

const log = (event: string, detail?: unknown) => console.info(`[staging] ${event}`, detail ?? '')

/** Inline styles the design carries here — no k- class exists for these. */
const H1: React.CSSProperties = {
  fontFamily: 'var(--k-font-display)',
  fontWeight: 400,
  fontSize: 38,
  letterSpacing: '-0.025em',
  margin: '6px 0 4px',
  lineHeight: 1.1,
}
const LEDE: React.CSSProperties = {
  fontSize: 14,
  color: 'var(--k-fg-3)',
  margin: 0,
  maxWidth: 640,
  lineHeight: 1.5,
}
const FOOT: React.CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  marginTop: 20,
  paddingTop: 16,
  borderTop: '1px solid var(--k-line)',
}
const FOOT_NOTE: React.CSSProperties = {
  fontSize: 12.5,
  color: 'var(--k-fg-4)',
  maxWidth: 560,
  lineHeight: 1.5,
}

const FILL_IMG: React.CSSProperties = {
  position: 'absolute',
  inset: 0,
  width: '100%',
  height: '100%',
  objectFit: 'cover',
  display: 'block',
}

function PhaseRow({
  label,
  state,
  clock,
  detail,
  frac,
  action,
}: {
  label: string
  state: 'done' | 'active' | 'wait'
  clock: string | null
  detail: string
  /** A real fraction, or null when the server reports no progress for it. */
  frac: number | null
  /** Shown beside the detail line when the phase needs a human. */
  action?: React.ReactNode
}) {
  const pct = frac == null ? 0 : Math.round(Math.min(Math.max(frac, 0), 1) * 100)
  return (
    <div style={{ opacity: state === 'wait' ? 0.55 : 1 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
        {state === 'done' ? (
          <Icon d={I.check} size={12} stroke={2.5} />
        ) : state === 'active' ? (
          <span className="k-paused-dot k-paused-dot--go" aria-hidden="true" />
        ) : (
          <span
            aria-hidden="true"
            style={{
              width: 6,
              height: 6,
              borderRadius: 99,
              background: 'var(--k-fg-4)',
              flex: '0 0 auto',
            }}
          />
        )}
        <span style={{ fontSize: 13, fontWeight: state === 'active' ? 600 : 500 }}>{label}</span>
        <span style={{ flex: 1 }} />
        {/* A phase that has not STARTED has no elapsed time to report. The
            clock is per-phase but was drawn on every row, so "Grouping into
            sets" sat at 'wait', said "Starts once every photo has been read",
            and claimed 42s so far directly beside it. */}
        {clock && state !== 'wait' ? (
          <span className="k-mono" style={{ fontSize: 11, color: 'var(--k-fg-4)' }}>
            {clock}
          </span>
        ) : null}
      </div>

      {/* Indeterminate ONLY where there is genuinely nothing to count. A
          determinate bar sitting at 0% reads as stopped, not as working. */}
      {state === 'active' && frac == null ? (
        <span className="k-progress k-progress--busy" style={{ display: 'block', width: '100%' }}>
          <span className="k-progress-bar" />
        </span>
      ) : (
        <span className="k-progress" style={{ display: 'block', width: '100%' }}>
          <span
            className={`k-progress-bar${state === 'active' ? ' k-progress-bar--live' : ''}`}
            style={{ width: `${state === 'done' ? 100 : pct}%` }}
          />
        </span>
      )}

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          marginTop: 5,
          fontSize: 11.5,
          color: 'var(--k-fg-4)',
        }}
      >
        <span style={{ flex: 1, minWidth: 0 }}>{detail}</span>
        {action}
      </div>
    </div>
  )
}

/** "4m 12s so far" -- a clock, not an estimate. We have no basis for an ETA. */
function elapsedLabel(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  if (total < 60) return `${total}s so far`
  const mins = Math.floor(total / 60)
  return `${mins}m ${String(total % 60).padStart(2, '0')}s so far`
}

/** Deletes in flight at once. Six is the house limit -- see removePhotos. */
const DELETE_CONCURRENCY = 6
/**
 * Statuses worth another go rather than abandoning the batch. Concurrent
 * writes against this backend produce the odd `502 Server disconnected`, and
 * on 2026-12-10 the service spent several minutes accepting connections
 * without answering them -- during which one unlucky photo killed a 470-set
 * delete and the dialog closed with the grid unchanged.
 */
const DELETE_RETRY_STATUS = new Set([408, 425, 429, 500, 502, 503, 504])
/** Attempts per photo, the first included. */
const DELETE_ATTEMPTS = 3

/**
 * Run `job` over every item, DELETE_CONCURRENCY at a time, and report how many
 * never succeeded. Shared by the two bulk actions on this page because they
 * had drifted into opposite failures: Delete stopped the entire batch at the
 * first hiccup, while Exclude fired one request PER SET simultaneously from a
 * bare `for` loop -- 274 concurrent writes against a backend that produced
 * several hundred `502 Server disconnected` at 20, and a 120-request-a-minute
 * rate limit it cleared in about three seconds.
 *
 * Per item: `404` is success (the end state is "this is not here", and a
 * retry that re-sends already-dead ids is how the Delete loop fed itself),
 * transient statuses retry with backoff, and a real refusal still throws so
 * the caller can stop and say why.
 */
async function runStagingWaves<T>(
  items: T[],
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
        if (err instanceof ApiError && err.status === 404) return
        const transient = !(err instanceof ApiError) || DELETE_RETRY_STATUS.has(err.status)
        if (!transient) throw err
        if (tries >= DELETE_ATTEMPTS) {
          stuck += 1
          return
        }
        await new Promise((resolve) => setTimeout(resolve, 400 * tries))
      }
    }
  }
  for (let i = 0; i < items.length; i += DELETE_CONCURRENCY) {
    const wave = items.slice(i, i + DELETE_CONCURRENCY)
    await Promise.all(wave.map(attempt))
    onProgress(i + wave.length)
  }
  return stuck
}

export default function StagingPage() {
  const { claimId = '' } = useParams()
  const [search] = useSearchParams()
  /** Where the adjuster came from, so Back returns there rather than guessing. */
  const cameFromPhotos = search.get('from') === 'photos'
  /** A specific photo to find in the grid, from the Photos tab's deep link. */
  const findPhotoId = Number(search.get('photo')) || null
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const [sel, setSel] = useState<string[]>([])
  const [selPhotos, setSelPhotos] = useState<number[]>([])
  const [noteFor, setNoteFor] = useState<string | null>(null)
  const [lightbox, setLightbox] = useState<{ key: string; i: number } | null>(null)
  const [confirmProcess, setConfirmProcess] = useState(false)
  /** Group keys queued for deletion, awaiting the destructive confirm. */
  const [confirmDelete, setConfirmDelete] = useState<string[] | null>(null)
  /* Photos actually gone, so a long delete counts up instead of just spinning. */
  const [deleted, setDeleted] = useState(0)
  /** Denominator for that count, so the bar can be determinate. */
  const [deleteTotal, setDeleteTotal] = useState(0)
  /** A merge or split about to destroy the adjuster's own words. */
  const [confirmNoteLoss, setConfirmNoteLoss] = useState<
    { kind: 'merge'; count: number } | { kind: 'split'; key: string } | null
  >(null)
  const [conflict, setConflict] = useState<string | null>(null)
  /** A clustering run is in flight and its sets have not landed yet. */
  const [awaitingSets, setAwaitingSets] = useState(false)

  const session = useQuery({
    queryKey: ['staging', claimId],
    queryFn: () => getStaging(claimId),
    retry: (count, error) => !(error instanceof ApiError && error.isMissing) && count < 2,
    refetchInterval: (q) => {
      const d = q.state.data as StagingSessionFull | undefined
      if (!d) return false
      const settling = d.status === 'uploading' || d.status === 'clustering'
      const shown =
        (d.groups ?? []).reduce((a, g) => a + g.photos.length, 0) + (d.ungrouped_photos?.length ?? 0)
      const extracting = pendingPhotos(d).length > 0 || d.photo_count > shown
      // Poll until the SETS arrive, not merely until the status settles --
      // status flips to `review` a beat before the groups are readable.
      const setsPending = awaitingSets && (d.groups?.length ?? 0) === 0
      return settling || extracting || setsPending ? 2500 : false
    },
  })

  const data = session.data
  /**
   * A group whose photos were all deleted SURVIVES on the backend as an empty
   * row (verified: deleting the last photo leaves {kind:"context", photos:[]}).
   * It is not a set -- it has nothing to show, promotes nothing, and counting
   * it reported "1 photo set" for a session with 0 photos.
   */
  const groups = useMemo(
    /* Ordered by earliest capture, NOT by the server's key order: a merge
       mints a new group_key, which sent a freshly merged set to the end of the
       grid and broke the walk-through order the adjuster shot in. */
    () => orderGroups((data?.groups ?? []).filter((g) => g.photos.length > 0)),
    [data],
  )
  const unassigned = data?.ungrouped_photos ?? []
  const stillExtracting = pendingPhotos(data)
  /**
   * Photos the server is still READING are not listed in the session at all
   * -- neither in a set nor loose -- so `stillExtracting` cannot see them.
   * `photo_count` does include them, so the difference is how many are in
   * flight. Every "wait for the photos" decision below uses this total.
   */
  const listed =
    (data?.groups ?? []).reduce((a, g) => a + g.photos.length, 0) + (data?.ungrouped_photos?.length ?? 0)
  const unlisted = Math.max(0, (data?.photo_count ?? 0) - listed)
  const reading = stillExtracting.length + unlisted
  /**
   * Photos the server has finished reading -- its own count, not ours.
   *
   * Held in state because `photos_extracted` is nullable and null means "not
   * available on this poll", never zero: dropping the bar back to the start
   * because one response omitted the number would be a worse lie than the one
   * this replaced. Reset when the session itself changes, so a second upload
   * does not inherit the first one's progress.
   */
  const sessionId = data?.id ?? null
  const lastSessionRef = useRef<number | null>(null)
  const [extracted, setExtracted] = useState(0)
  useEffect(() => {
    const reported = data?.photos_extracted
    if (lastSessionRef.current !== sessionId) {
      lastSessionRef.current = sessionId
      setExtracted(typeof reported === 'number' ? reported : 0)
      return
    }
    if (typeof reported === 'number' && Number.isFinite(reported)) setExtracted(reported)
  }, [sessionId, data?.photos_extracted])
  const readDone = Math.min(Math.max(0, extracted), data?.photo_count ?? 0)
  /**
   * Grouping's own progress, from the server (backend 2026-11-23). Held in
   * state for the same reason as `extracted`: a null poll keeps the last
   * value, the bar never steps back except on a retry, and a new session
   * starts from nothing. `nextGroupingPercent` carries those rules.
   */
  const lastGroupSessionRef = useRef<number | null>(null)
  const [groupPct, setGroupPct] = useState<number | null>(null)
  useEffect(() => {
    if (!data) return
    const fresh = lastGroupSessionRef.current !== sessionId
    lastGroupSessionRef.current = sessionId
    setGroupPct((prev) => nextGroupingPercent(fresh ? null : prev, data))
  }, [sessionId, data?.clustering_percent, data?.clustering_done, data?.clustering_total])
  /*
   * ELAPSED TIME, because it is the only number on this panel that honestly
   * moves while the server reports nothing. The ref holds the moment reading
   * began and survives the 2.5s poll; the interval exists purely to re-render
   * once a second, and is keyed off the BOOLEAN so a poll that changes the
   * count does not restart the clock.
   */
  const isReading = reading > 0
  const [readSince, setReadSince] = useState<number | null>(null)
  const [readNow, setReadNow] = useState(() => Date.now())
  const readingFor = elapsedLabel(readSince ? readNow - readSince : 0)


  /** A loose photo is only actionable once its extraction finishes. */
  const loose = unassigned.filter(isActionable)

  useEffect(() => {
    if (awaitingSets && groups.length > 0) {
      log('sets landed', { sets: groups.length })
      setAwaitingSets(false)
    }
  }, [awaitingSets, groups.length])

  /**
   * Clustering fires on arrival. The design has no "Cluster photos" button --
   * grouping is what the machine already did before this screen opened, so an
   * empty state with a trigger would ask the adjuster to do its job.
   */
  const autoFired = useRef(false)
  /**
   * Not before this time. A photo still being READ is not listed in the
   * session at all, so "nothing extracting" can be true while the server is
   * still working -- and grouping then answers 409 "extraction still in
   * progress". That used to be the end of it: the auto-fire was spent and a
   * one-photo upload sat on "uploading" forever. A 409 now re-arms it.
   */
  const retryClusterAt = useRef(0)
  useEffect(() => {
    if (!data || autoFired.current || awaitingSets || cluster.isPending) return
    if (Date.now() < retryClusterAt.current) return
    const none = (data.groups?.length ?? 0) === 0
    /*
     * ⛔ GATED ON stillExtracting, NOT on `reading`.
     *
     * `reading` counts unlisted photos too -- `photo_count` minus everything
     * the session names -- and before the FIRST cluster the session names
     * nothing: groups is null and ungrouped_photos is empty. So a one-photo
     * upload sat at `reading === 1` forever, waiting to be listed by the very
     * clustering run this gate was blocking. Measured on a live session:
     * status "uploading", photo_count 1, groups null, updated_at never moving.
     *
     * Firing early is the cheap mistake and it is already handled: the server
     * answers 409 "extraction still in progress" and the handler re-arms this
     * with a delay. Not firing is the expensive one -- nothing else ever
     * starts.
     */
    const stillReading = stillExtracting.length > 0
    /*
     * ⛔ NEVER WHILE A PASS IS ALREADY RUNNING.
     *
     * `status === 'clustering'` means one was started. This used to fire
     * anyway, and on 2026-10-08 it did: the owner reloaded a session whose job
     * the queue had already retried, and a SECOND vision pass ran beside the
     * first for eight minutes, both writing the same groups. The backend is
     * adding a server-side guard, but firing a request we know is a no-op --
     * and which was a race before that guard existed -- is not something to
     * leave to the server.
     *
     * A genuinely dead job is not this code's problem: the queue retries it,
     * a backend sweep re-queues it twice more, and what survives that lands on
     * the admin stuck list.
     */
    const alreadyRunning = data.status === 'clustering'
    if (none && data.photo_count > 0 && !stillReading && !alreadyRunning && data.status !== 'processed') {
      autoFired.current = true
      log('auto-clustering — no sets yet, nothing mid-extraction', {
        photos: data.photo_count,
        unlisted,
      })
      cluster.mutate()
    }
  })

  const applySession = (next: StagingSessionFull) =>
    queryClient.setQueryData(['staging', claimId], next)
  const byKey = (key: string) => groups.find((g) => g.group_key === key)

  const fail =
    (action: 'merge' | 'cluster' | 'remainder' | 'other', label: string) => (error: unknown) => {
      if (error instanceof ApiError) {
        log(`${label} FAILED`, {
          status: error.status,
          detail: error.detail,
          requestId: error.requestId,
        })
        // A 409 is never a failure here -- it is "not yet" or "that would undo
        // your work", so it reads as the design's inline explanation.
        if (error.status === 409 && action !== 'other') {
          setConflict(conflictCopy(action, error.detail))
          return
        }
        setConflict(`${label} failed — HTTP ${error.status}: ${error.message422}`)
        return
      }
      setConflict(`${label} failed.`)
    }

  const cluster = useMutation({
    mutationFn: () => runCluster(claimId),
    onSuccess: () => {
      setAwaitingSets(true)
      void session.refetch()
    },
    onError: (error) => {
      // The photos are still being read: not a failure, just early. Try again
      // on a later poll rather than surfacing an error or giving up.
      if (error instanceof ApiError && error.status === 409 && /extract/i.test(JSON.stringify(error.detail ?? ''))) {
        log('grouping early — photos still being read; retrying')
        autoFired.current = false
        retryClusterAt.current = Date.now() + 3000
        return
      }
      fail('cluster', 'Grouping')(error)
    },
  })

  const remainder = useMutation({
    mutationFn: () => clusterRemainder(claimId),
    onSuccess: () => {
      setAwaitingSets(true)
      void session.refetch()
    },
    onError: (error) => {
      // Clicked while a photo is still being read: wait and try again.
      if (error instanceof ApiError && error.status === 409 && /extract/i.test(JSON.stringify(error.detail ?? ''))) {
        window.setTimeout(() => remainder.mutate(), 3000)
        return
      }
      fail('remainder', 'Grouping the late photos')(error)
    },
  })

  const merge = useMutation({
    mutationFn: (kind: GroupKind) =>
      mergeGroups(claimId, {
        group_keys: sel.length ? sel : undefined,
        photo_ids: selPhotos.length ? selPhotos : undefined,
        kind,
      }),
    onSuccess: (next) => {
      log('merged — a NEW group_key was minted and the sources pruned')
      setSel([])
      setSelPhotos([])
      applySession(next)
    },
    onError: fail('merge', 'Merge'),
  })

  /**
   * Pull ONE photo out of a set, leaving the rest merged.
   *
   * Splitting was all-or-nothing: a set of three with one wrong photo had to
   * be blown apart and the two correct ones merged back by hand. The merge
   * endpoint already does this -- given bare `photo_ids` it mints a new set
   * from exactly those photos and prunes them from wherever they were -- so
   * "merge this one photo into a set of its own" IS the eject.
   *
   * `kind: 'item'` explicitly: the default would silently convert it, and a
   * photo pulled out of a context set should become its own candidate item,
   * which is the reason anyone pulls one out.
   */
  const eject = useMutation({
    mutationFn: (photoId: number) =>
      mergeGroups(claimId, { photo_ids: [photoId], kind: 'item' }),
    onSuccess: (next) => {
      log('ejected one photo into its own set')
      applySession(next)
    },
    onError: fail('merge', 'Removing that photo from its set'),
  })

  const split = useMutation({
    mutationFn: (key: string) => ungroup(claimId, key),
    onSuccess: applySession,
    onError: fail('other', 'Split'),
  })

  const reclassify = useMutation({
    mutationFn: ({ key, kind }: { key: string; kind: GroupKind }) =>
      reclassifyGroup(claimId, key, kind),
    onSuccess: applySession,
    onError: fail('other', 'Exclude'),
  })

  /**
   * Exclude a whole selection -- the bulk sibling of `reclassify`.
   *
   * The selection bar used to call `reclassify.mutate` inside a `for` loop, so
   * excluding 274 sets opened 274 writes at once and each response called
   * `applySession` with a snapshot from a different moment, the last one
   * landing wins. It also cleared the selection immediately, while the
   * requests were still in flight, so there was nothing left to retry with.
   *
   * Six at a time, ONE refetch at the end, and the selection is held until the
   * run finishes.
   */
  const excludeSets = useMutation({
    mutationFn: async (keys: string[]) => {
      setDeleted(0)
      setDeleteTotal(keys.length)
      const stuck = await runStagingWaves(
        keys,
        (key) => reclassifyGroup(claimId, key, 'context'),
        setDeleted,
      )
      return { asked: keys.length, stuck }
    },
    onSuccess: ({ asked, stuck }) => {
      log(`excluded ${asked - stuck} of ${asked} sets`)
      setSel([])
      setDeleted(0)
      setDeleteTotal(0)
      if (stuck > 0) {
        setConflict(
          `${fmtInt(stuck)} of ${fmtInt(asked)} sets would not exclude after ${DELETE_ATTEMPTS} tries. ` +
            `The rest are excluded. The ones still marked as items can be selected and excluded again.`,
        )
      }
      void session.refetch()
    },
    onError: (error: unknown) => {
      const got = deleted
      setDeleted(0)
      setDeleteTotal(0)
      if (got > 0) log(`exclude stopped after ${got} sets`)
      setConflict(
        error instanceof ApiError
          ? `Exclude failed — HTTP ${error.status}: ${error.message422}`
          : 'Exclude failed.',
      )
      void session.refetch()
    },
  })

  const note = useMutation({
    mutationFn: ({ key, text }: { key: string; text: string | null }) =>
      setGroupNote(claimId, key, text),
    onSuccess: (next) => {
      setNoteFor(null)
      applySession(next)
    },
    onError: fail('other', 'Saving the note'),
  })

  /**
   * One DELETE per member photo -- the API deletes photos, not groups, and the
   * emptied group row stays behind (filtered out above).
   *
   * IN WAVES OF SIX, not one at a time. The old loop awaited each delete in
   * turn, and its reason was good -- stop on a partial failure rather than
   * fire the rest into a known refusal -- but it priced that guarantee per
   * photo. Clearing a wrongly-dropped 53-photo batch was 53 round trips, about
   * a quarter of a minute of a button reading "Deleting..." with nothing else
   * to say.
   *
   * Six is the house limit (upload chunks, the bulk photo promote, the paged
   * readers). Not higher: 20 concurrent writes against this backend earned
   * several hundred `502 Server disconnected` on 2026-12-06.
   *
   * ONE BAD PHOTO NO LONGER ENDS THE BATCH, and that reversal is the whole
   * point of this mutation's second draft. The first stopped at the first
   * throw on purpose -- "don't fire the rest into a known refusal" -- but it
   * could not tell a refusal from a hiccup, and at 470 sets a hiccup is
   * near-certain. Measured on 2026-12-10: a 460-set delete moved ten sets and
   * stopped, the dialog closed, the grid still showed every photo, so the
   * adjuster pressed Delete again -- which re-sent ids that were already gone,
   * took a 404 on the first wave, and stopped again. Ten sets a click, for as
   * long as anyone was willing to keep clicking.
   *
   * So each photo is judged on its own:
   *   404        -- already gone, which IS the goal. Counts as done.
   *   transient  -- retried with a short backoff, then left for the summary.
   *   anything else (401/403/409/422) -- a real refusal, and it still throws.
   */
  const removePhotos = useMutation({
    mutationFn: async (keys: string[]) => {
      const ids = keys.flatMap((k) => byKey(k)?.photos.map((p) => p.id) ?? [])
      setDeleted(0)
      setDeleteTotal(ids.length)
      /** Photos that survived every attempt, reported rather than swallowed. */
      const stuck = await runStagingWaves(
        ids,
        (id) => deleteStagingPhoto(claimId, id),
        setDeleted,
      )
      return { asked: ids.length, stuck }
    },
    onSuccess: ({ asked, stuck }) => {
      log(`deleted ${asked - stuck} of ${asked} staged photos`)
      setConfirmDelete(null)
      setSel([])
      setDeleted(0)
      setDeleteTotal(0)
      if (stuck > 0) {
        setConflict(
          `${fmtInt(stuck)} of ${fmtInt(asked)} photos would not delete after ${DELETE_ATTEMPTS} tries. ` +
            `The rest are gone. Select the ones still showing and try again.`,
        )
      }
      void session.refetch()
    },
    onError: (error: unknown) => {
      setConfirmDelete(null)
      /* Some photos ARE gone. The count says how many rather than leaving the
         adjuster to recount -- and the refetch is unconditional, because a
         stale grid after a failed delete is what caused the repeat-clicking. */
      const got = deleted
      setDeleted(0)
      setDeleteTotal(0)
      if (got > 0) log(`delete stopped after ${got} photos`)
      if (error instanceof ApiError) {
        log('DELETE FAILED', { status: error.status, detail: error.detail, requestId: error.requestId })
        setConflict(
          error.status === 409
            ? deleteConflictCopy(error.detail)
            : `Delete failed — HTTP ${error.status}: ${error.message422}`,
        )
      } else {
        setConflict('Delete failed.')
      }
      void session.refetch()
    },
  })

  const process = useMutation({
    /**
     * The claim's tallies are read FIRST, so the processing screen can count
     * this run alone: a second upload used to show "2 of 2 items priced" when
     * it had created nothing, because it counted every line on the claim.
     */
    mutationFn: async () => {
      const before = await api
        .get<ClaimSummary>(`/v1/claims/${encodeURIComponent(claimId)}`)
        .then((c) => c.status_counts)
        .catch(() => null)
      const r = await processStaging(claimId)
      return { r, before }
    },
    onSuccess: ({ r, before }) => {
      log('processed — the POST carried NO body', r)
      setConfirmProcess(false)
      void queryClient.invalidateQueries({ queryKey: ['claim-items', claimId] })
      void queryClient.invalidateQueries({ queryKey: ['claim', claimId] })
      // Not straight to the worksheet: the run has only just started, and an
      // inventory that is half-built reads as an inventory that is wrong.
      const run: ProcessingRun = {
        created: r.items_created,
        skipped: r.skipped_photos?.length ?? 0,
        before,
      }
      navigate(`/claims/${claimId}/processing`, { state: { run } })
    },
    onError: fail('other', 'Processing'),
  })

  /**
   * ARRIVING FROM THE PHOTOS TAB, pointed at one photo.
   *
   * "Open staging" used to land on the top of the grid: on a 200-set session
   * that means scrolling to find the set you had just been looking at, with
   * nothing marking it when you got there. The card already carries
   * `data-set={group.group_key}`, so the set holding that photo can be scrolled
   * to and outlined.
   *
   * Runs once per arrival and only after the sets exist -- clustering may still
   * be running when the page opens.
   */
  const foundSet = findPhotoId
    ? groups.find((g) => g.photos.some((p) => p.id === findPhotoId))
    : undefined
  const foundKey = foundSet?.group_key ?? null
  const scrolledTo = useRef<string | null>(null)
  useEffect(() => {
    if (!foundKey || scrolledTo.current === foundKey) return
    const el = document.querySelector(`[data-set="${CSS.escape(foundKey)}"]`)
    if (!(el instanceof HTMLElement)) return
    scrolledTo.current = foundKey
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    el.classList.add('k-stageset--found')
    // Long enough to catch the eye after a smooth scroll, then out of the way:
    // a permanent outline would read as a selection the adjuster had made.
    const t = setTimeout(() => el.classList.remove('k-stageset--found'), 2600)
    return () => clearTimeout(t)
  }, [foundKey])

  const itemSets = groups.filter((g) => g.kind === 'item')
  const excluded = groups.filter((g) => g.kind === 'context')
  const duplicates = groups.filter((g) => g.kind === 'duplicate')
  const multi = groups.filter((g) => g.photos.length > 1)
  const noted = groups.filter((g) => g.note)
  /**
   * Sets clustering could not validate. Counted so the adjuster can see there
   * IS work here before scrolling 55 cards looking for it -- a set that stays
   * unread promotes to an unpriced line.
   */
  const unreadable = groups.filter(needsRescueNote)
  const busy =
    merge.isPending ||
    split.isPending ||
    process.isPending ||
    reclassify.isPending ||
    removePhotos.isPending ||
    excludeSets.isPending
  const selCount = sel.length + selPhotos.length
  const clustering =
    cluster.isPending || remainder.isPending || awaitingSets || data?.status === 'clustering'

  /**
   * Processing is TERMINAL and spends real vendor searches. Once a session has
   * promoted its sets, re-running would bill the whole claim again -- so the
   * action is withdrawn rather than merely discouraged. Every editing control
   * goes with it: the rows now exist on the worksheet, and a merge here would
   * describe a grouping the line items no longer follow.
   */
  const isProcessed = data?.status === 'processed'

  /*
   * "Nothing in this upload" has to EARN the right to say so.
   *
   * A session that has just been created legitimately reports 0 photos for a
   * moment while the rows land, so showing the empty screen on the first
   * answer made the upload flow flash it and then jump into grouping --
   * owner, after going straight from Add photos to staging: "the screen
   * shifted to the new nothing to upload screen and then jumped into the
   * group and stage photos page."
   *
   * A wrong screen shown confidently for a second is worse than a plain one
   * shown for two, so emptiness now has to HOLD for a few polls before it is
   * believed. Any photo arriving resets it immediately -- the flag only ever
   * delays bad news, never good.
   */
  const EMPTY_GRACE_MS = 9000
  const zeroPhotos =
    session.isSuccess && !!data && !isProcessed && (data.photo_count ?? 0) === 0
  const [emptyHeld, setEmptyHeld] = useState(false)
  useEffect(() => {
    if (!zeroPhotos) {
      setEmptyHeld(false)
      return
    }
    const id = setTimeout(() => setEmptyHeld(true), EMPTY_GRACE_MS)
    return () => clearTimeout(id)
  }, [zeroPhotos])

  /**
   * HOW MANY PHOTOS ARE LEFT TO READ -- the server's own figure.
   *
   * `reading` counts photos the session has not LISTED, which it cannot do
   * until clustering runs, so it stays pinned at the full count for the whole
   * pass. That is the right question for gating the grouping actions and the
   * wrong one for telling the adjuster what is happening. `photos_extracted`
   * answers that; `reading` is the fallback only while the field is absent.
   */
  const readLeft =
    typeof data?.photos_extracted === 'number'
      ? Math.max(0, (data?.photo_count ?? 0) - readDone)
      : reading

  const readingDone = (data?.photo_count ?? 0) > 0 && readLeft === 0
  const groupingDone = groups.length > 0
  const groupingActive = !groupingDone && (clustering || readingDone)

  /*
   * When each phase started and finished, so each row shows its own clock
   * rather than one timer the adjuster has to attribute.
   *
   * ⛔ PERSISTED, because a reload used to restart them. A clock that resets
   * when you refresh is worse than no clock: it reports a fresh wait on work
   * that has been running for ten minutes, which is exactly the moment someone
   * refreshes to check whether anything is stuck.
   *
   * Keyed by the staging session id, so a second upload gets its own clocks.
   * The limit is that this is per-browser -- the session itself carries no
   * timestamp, so opening the claim elsewhere starts the clock again. A
   * `created_at` on the staging session would fix that properly.
   */
  const marksKey = sessionId == null ? null : `kevin.staging.${sessionId}.marks`
  const [marks, setMarks] = useState<Record<string, { start?: number; end?: number }>>({})
  useEffect(() => {
    if (!marksKey) return
    try {
      const raw = localStorage.getItem(marksKey)
      setMarks(raw ? (JSON.parse(raw) as Record<string, { start?: number; end?: number }>) : {})
    } catch {
      setMarks({})
    }
  }, [marksKey])
  const stamp = (key: string, field: 'start' | 'end') =>
    setMarks((m) => {
      if (m[key]?.[field]) return m
      const next = { ...m, [key]: { ...m[key], [field]: Date.now() } }
      try {
        if (marksKey) localStorage.setItem(marksKey, JSON.stringify(next))
      } catch {
        /* private window or blocked storage -- the clock still runs this visit */
      }
      return next
    })
  useEffect(() => {
    if (isReading) stamp('read', 'start')
    if (readingDone) stamp('read', 'end')
  }, [isReading, readingDone])
  useEffect(() => {
    if (groupingActive) stamp('group', 'start')
    if (groupingDone) stamp('group', 'end')
  }, [groupingActive, groupingDone])

  /**
   * Prefer the SERVER's timestamp for a phase's start (backend e0a8f3e).
   *
   * The local marks stay as the fallback -- they are all there is before a
   * clustering job is enqueued, and on any session predating these fields --
   * but wherever the server has an answer it is the right one: it survives a
   * reload, it is the same on every device, and it is measuring the job rather
   * than the page.
   */
  const serverStart = (key: string): number | null => {
    const iso = key === 'read' ? data?.created_at : data?.clustering_started_at
    if (!iso) return null
    const t = Date.parse(iso)
    return Number.isFinite(t) ? t : null
  }

  /**
   * Grouping has been running longer than it should.
   *
   * ⛔ CORRECTED 2026-10-08, and the first version was dangerous. It was built
   * on "a killed clustering job never resumes", which the backend retracted
   * the same day: the QUEUE retries it, and a backend sweep re-queues twice
   * more after that. So the row offered a Restart button that would have
   * started a SECOND pass beside a live one — which is exactly the defect that
   * produced three vision passes on one upload, two of them racing.
   *
   * There is now no action here, because there is no action the adjuster
   * should take: recovery is automatic, and what survives it reaches the admin
   * stuck list. This only says the wait is longer than normal, so nobody sits
   * wondering whether the page is broken.
   *
   * 12 minutes, not the 150s I first used: a real pass over 126 photos took
   * about NINE (13:57 to 14:06 on session 88), so the first threshold would
   * have fired in the middle of healthy work.
   *
   * Measured from `clustering_started_at` now that the server sends it, so
   * this is how long the JOB has run rather than how long this tab has been
   * open. A reload no longer resets it and a second device agrees with the
   * first.
   */
  const groupingStalled = (() => {
    const start = serverStart('group') ?? marks.group?.start
    if (!start || groupingDone || !groupingActive) return false
    return readNow - start > 12 * 60_000
  })()


  const phaseClock = (key: string): string | null => {
    const m = marks[key]
    const start = serverStart(key) ?? m?.start
    if (!start) return null
    return elapsedLabel((m?.end ?? readNow) - start)
  }

  /* One ticking clock for every phase row. It has to outlive extraction --
     grouping has no progress of its own, so its elapsed time is the only thing
     on that row that moves. */
  const ticking =
    isReading || (!isProcessed && groups.length === 0 && (data?.photo_count ?? 0) > 0)
  useEffect(() => {
    if (!isReading) setReadSince(null)
    else setReadSince(Date.now())
  }, [isReading])
  useEffect(() => {
    if (!ticking) return
    const id = setInterval(() => setReadNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [ticking])
  const selectable = !isProcessed
  const canProcess = !busy && !isProcessed && itemSets.length > 0

  /* Is the real Begin-processing button on screen? Watched rather than
     guessed from scroll position, which would have to know the page height. */
  const footerGoRef = useRef<HTMLButtonElement | null>(null)
  const [footerGoVisible, setFooterGoVisible] = useState(false)
  useEffect(() => {
    const el = footerGoRef.current
    if (!el) {
      setFooterGoVisible(false)
      return
    }
    const io = new IntersectionObserver((entries) => {
      setFooterGoVisible(entries.some((e) => e.isIntersecting))
    })
    io.observe(el)
    return () => io.disconnect()
  }, [isProcessed, groups.length])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (lightbox) setLightbox(null)
      else if (noteFor) setNoteFor(null)
      else if (selCount) {
        setSel([])
        setSelPhotos([])
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [lightbox, noteFor, selCount])

  if (session.error instanceof ApiError && session.error.isMissing) {
    return (
      <div className="k-intake">
        <AppHeader />
        <div className="k-intake-body">
          <div className="k-empty">
            <h2>Nothing staged yet</h2>
            <p>Add photos to this claim to start a staging session.</p>
            <Link to={`/claims/${encodeURIComponent(claimId)}/add-photos`} className="k-btn">
              Add photos
            </Link>
          </div>
        </div>
      </div>
    )
  }

  /*
   * A session that EXISTS but holds no photos.
   *
   * 404 was handled; this was not, so an empty session fell through to the
   * whole grouping surface with every counter reading 0 -- and worse, the
   * phase card ran. `readingDone` requires `photo_count > 0`, so with no
   * photos the Reading row can never finish: it sat 'active' forever,
   * announcing "0 of 0 read" under a moving bar with a clock counting up.
   * The screen said work was under way on an upload that did not exist.
   *
   * Reached by uploading RECEIPTS and then deleting the lines they produced:
   * receipts never belong in staging (they are not photographs to identify,
   * they are already line items), but the session they leave behind is real
   * and empty, and the worksheet's open-into-staging rule then sent the
   * adjuster here with nothing to do.
   */
  const sessionEmpty = zeroPhotos && emptyHeld && groups.length === 0

  if (sessionEmpty) {
    return (
      <div className="k-intake">
        <AppHeader />
        <div className="k-intake-body">
          <div className="k-empty">
            <h2>Nothing in this upload</h2>
            <p>
              No photos reached this staging session, so there is nothing to group. Receipts and
              written lists skip staging — they go straight to the worksheet.
            </p>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
              <Link to={`/claims/${encodeURIComponent(claimId)}/add-photos`} className="k-btn">
                Add photos
              </Link>
              <Link to={`/claims/${encodeURIComponent(claimId)}`} className="k-btn k-btn--ghost">
                Back to the worksheet
              </Link>
            </div>
          </div>
        </div>
      </div>
    )
  }

  /**
   * Begin processing PROCESSES. Owner, 2026-09-18: a confirm that only
   * restated the set count the page already shows was a second click for
   * nothing. The dialog now appears only when photos would be left out --
   * still being read, or in no set -- which the page does not make obvious.
   */
  const leftOut = reading + loose.length
  const beginProcessing = () => (leftOut ? setConfirmProcess(true) : process.mutate())

  const noteTarget = noteFor ? byKey(noteFor) : null
  const lightboxSet = lightbox ? byKey(lightbox.key) : null

  return (
    <div className="k-intake">
      <AppHeader />

      <div className="k-intake-body">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
          <div>
            {/* Staging's parent is the upload, not the worksheet. */}
            {/* Back goes where you CAME FROM. This always pointed at
                add-photos, which is right when staging follows an upload and
                wrong when you arrived from the Photos tab chasing one excluded
                set -- it sent you to a drop zone and lost your place. */}
            <Link
              to={
                cameFromPhotos
                  ? `/claims/${encodeURIComponent(claimId)}/photos`
                  : `/claims/${encodeURIComponent(claimId)}/add-photos`
              }
              className="k-crumb"
              title={cameFromPhotos ? 'Back to the claim photos' : 'Back to upload'}
            >
              <Icon d={I.chevleft} size={13} />{' '}
              {cameFromPhotos ? 'Back to photos' : 'Back to upload'}
            </Link>
            <h1 style={H1}>Group &amp; stage photos</h1>

            {/* Spaced off the title above and the paragraph below: packed
                together the three read as one block. */}
            <div className="k-stage-alerts">
              {data?.status === 'uploading' ? (
                <Alert tone="neutral" title="Photos are still landing">
                  New sets appear as they arrive.
                </Alert>
              ) : null}

              {/* A second drop APPENDS: staging is scoped to THIS session only.
                  Held back until there are sets to scope. While grouping is
                  still running this is the loudest thing on the screen and it
                  answers a question nobody has yet -- the one being asked is
                  "what is happening", and a caveat about other sessions reads
                  as the answer to it. */}
              {clustering && groups.length === 0 ? null : (
                <Alert
                  tone="info"
                  title={`Staging this upload only — ${fmtInt(data?.photo_count ?? 0)} ${
                    (data?.photo_count ?? 0) === 1 ? 'photo' : 'photos'
                  }`}
                >
                  Anything already processed on this claim stays as it is.
                </Alert>
              )}
            </div>

            {/* The invitation to arrange sets is false once they are promoted --
                the run already happened and the rows exist. */}
            <p style={LEDE}>
              {isProcessed ? (
                <>
                  These <strong>{fmtInt(groups.length)} photo sets</strong> were submitted and
                  became {fmtInt(itemSets.length)} line items. This is the record of how the photos
                  were grouped — the items themselves are edited on the worksheet.
                </>
              ) : clustering && groups.length === 0 ? (
                /* The past tense below is a LIE while this is still running,
                   and it is the sentence a first-time user reads to find out
                   where they are: it describes sets that do not exist yet,
                   next to an empty grid. Say what is happening now, and what
                   they will be asked to do when it lands. */
                <>
                  Kevin is reading capture times and grouping the photos into{' '}
                  <strong>proposed photo sets</strong> — one set becomes at most one line item.
                  Nothing has been identified and nothing is priced yet. When the sets appear you
                  can merge, split, exclude and annotate them before anything is processed.
                </>
              ) : (
                <>
                  Your upload was pre-clustered by capture time into{' '}
                  <strong>proposed photo sets</strong> — one set becomes at most one line item.
                  Nothing has been identified yet. Merge sets that show the same item, split ones
                  that don’t, exclude overview shots, and add a note wherever the photo alone won’t
                  tell Kevin what it’s looking at.
                </>
              )}
            </p>
          </div>

          <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
            {/* Add photos survives a processed session -- a second drop opens
                the NEXT session and appends, which is the multi-session flow. */}
            <Link to={`/claims/${encodeURIComponent(claimId)}/add-photos`} className="k-btn k-btn--ghost">
              <Icon d={I.plus} size={12} /> Add photos
            </Link>

            {/* Process and Reset are gone, not greyed: a disabled control still
                invites the click, and neither has anything left to do here. */}
            {isProcessed ? (
              <Link to={`/claims/${claimId}`} className="k-btn">
                Open worksheet →
              </Link>
            ) : null}

            {isProcessed ? null : (
              <>
            <button
              type="button"
              className="k-btn k-btn--ghost"
              disabled={busy || clustering}
              onClick={() => {
                // A rebuild discards every group -- and the authored set notes
                // with them. Photo notes survive; the sentences do not.
                const authored = groups.filter((g) => g.note_source === 'adjuster' && g.note).length
                if (
                  authored &&
                  !window.confirm(
                    `Resetting rebuilds every set. ${authored} note${authored === 1 ? '' : 's'} you wrote on set${authored === 1 ? '' : 's'} will be discarded (the notes on individual photos are kept). Reset anyway?`,
                  )
                )
                  return
                autoFired.current = false
                cluster.mutate()
              }}
            >
              Reset to proposed sets
            </button>
            <button
              type="button"
              className="k-btn"
              disabled={!canProcess || process.isPending}
              onClick={beginProcessing}
            >
              {process.isPending ? 'Processing…' : 'Begin processing →'}
            </button>
              </>
            )}
          </div>
        </div>

        {/* Sets, never line items -- the item count is unknown until Vision runs. */}
        <section className="k-stage-tally">
          {(
            [
              ['Photos', data?.photo_count ?? 0, null],
              ['Photo sets', groups.length, 'accent'],
              ['Multi-photo sets', multi.length, null],
              /*
               * "Excluded", not "You excluded". The clusterer classifies sets
               * as context on its own -- a 23-photo upload came back with
               * three already set aside (a blurred frame, a crowded shot, one
               * more) before the adjuster had touched anything. Telling them
               * THEY excluded three sets sends them looking for a decision
               * they never made, on the screen whose whole premise is that
               * Kevin proposes and they decide. The session does not record
               * who set a kind, so the honest label names the state and not
               * the actor.
               */
              ['Excluded', excluded.length, 'quiet'],
              [
                'Needs a note',
                unreadable.length,
                unreadable.length ? 'warn' : 'quiet',
              ],
              ['With a note', noted.length, noted.length ? 'accent' : 'quiet'],
              ['Duplicates removed', duplicates.length, 'quiet'],
            ] as [string, number, string | null][]
          ).map(([label, value, tone]) => (
            <div key={label} className="k-stage-tally-cell">
              <div
                className="k-stage-tally-v"
                style={
                  tone === 'accent'
                    ? { color: 'var(--k-accent)' }
                    : tone === 'warn'
                      ? { color: 'var(--k-warn)' }
                      : tone === 'quiet'
                        ? { color: 'var(--k-fg-3)' }
                        : undefined
                }
              >
                {fmtInt(value)}
              </div>
              <div className="k-stage-tally-l">{label}</div>
            </div>
          ))}
        </section>

        <div className="k-stage-countline">
          {isProcessed ? (
            <>
              How this batch was grouped · <strong>{fmtInt(groups.length)}</strong> sets →{' '}
              <strong>{fmtInt(itemSets.length)}</strong> line items
            </>
          ) : (
            <>
              Showing <strong>{fmtInt(groups.length)}</strong> {groups.length === 1 ? 'set' : 'sets'} · {fmtInt(groups.length)}{' '}
              proposed by Kevin
              <span style={{ color: 'var(--k-fg-4)' }}>
                {' '}
                · select sets to merge, exclude, or delete them
              </span>
              {/*
                SELECT ALL. Delete has always been able to take a whole
                selection; there was simply no way to MAKE one bigger than
                your patience. Owner, 2026-12-06, having uploaded the wrong
                batch: "I don't have a select all button" -- 43 sets, 43
                clicks, to undo one mistaken drop.

                Deliberately not a header checkbox: the tri-state control
                that implies (none / some / all) reads as a filter on a
                grid of picture cards. A plain verb that flips to its
                opposite says what it does.
              */}
              {groups.length > 0 ? (
                <button
                  type="button"
                  className="k-stage-selall"
                  onClick={() =>
                    setSel(sel.length === groups.length ? [] : groups.map((g) => g.group_key))
                  }
                >
                  {sel.length === groups.length
                    ? 'Clear selection'
                    : `Select all ${fmtInt(groups.length)}`}
                </button>
              ) : null}
            </>
          )}
        </div>

        {isProcessed ? (
          <div className="k-tray k-tray--pending">
            <div className="k-tray-hd">
              <Icon d={I.check} size={14} />
              <span className="k-tray-t">
                These sets have been processed — they are line items on the worksheet now. The
                grouping is kept here as a record of what was submitted; correcting an item is done
                on the row, not by re-running.
              </span>
            </div>
          </div>
        ) : null}

        {/* A 409 is "not yet" or "that would undo your work" — inline, never red. */}
        {conflict ? (
          <div className="k-tray k-tray--pending">
            <div className="k-tray-hd">
              <Icon d={I.info} size={14} />
              <span className="k-tray-t">{conflict}</span>
              <div style={{ flex: 1 }} />
              <button
                type="button"
                className="k-btn k-btn--sm k-btn--ghost"
                onClick={() => setConflict(null)}
              >
                Dismiss
              </button>
            </div>
          </div>
        ) : null}

        {/*
          * ONE SOURCE FOR "IS IT STILL READING", because two of them openly
          * contradicted each other on screen: the headline counted photos the
          * session has not LISTED yet (which it cannot until clustering runs,
          * so it stays at the full count for the whole pass) while the bar
          * under it counted `photos_extracted` from the server. The result was
          * "126 photos are still processing" above "126 of 126 read" above a
          * full green bar.
          *
          * The server's count wins. `reading` still gates the grouping actions,
          * where "not listed yet" is the right question -- but it is no longer
          * allowed to narrate.
          */}
        {loose.length > 0 ? (
          <div className={'k-tray' + (loose.length === 0 ? ' k-tray--pending' : '')}>
            <div className="k-tray-hd">
              <Icon d={loose.length ? I.warn : I.clock} size={14} />
              <span className="k-tray-t">
                {loose.length
                  ? `${loose.length} ${loose.length === 1 ? 'photo' : 'photos'} arrived after grouping ran, so ${loose.length === 1 ? 'it is' : 'they are'} on ${loose.length === 1 ? 'its' : 'their'} own below — merge, note or exclude ${loose.length === 1 ? 'it' : 'them'} like any other set.`
                  : `Reading ${readLeft} more ${readLeft === 1 ? 'photo' : 'photos'}. Nothing to do yet.`}
                {loose.length > 0 && reading > 0
                  ? ` ${reading} more ${reading === 1 ? 'is' : 'are'} still processing.`
                  : ''}

                {/*
                  * HOW FAR IN. "209 photos are still processing" with nothing
                  * moving is indistinguishable from a frozen page, and reading
                  * a 1.3 GB drop takes minutes. The numbers were already here
                  * -- photo_count against the ones the session has listed --
                  * they just were not shown.
                  */}
                {reading > 0 && (data?.photo_count ?? 0) > 0 ? (
                  <span style={{ display: 'block', marginTop: 8, maxWidth: 380 }}>
                    {/*
                      * A BAR PINNED AT 0% IS WORSE THAN NO BAR.
                      *
                      * This read "0 of 209" for several minutes on a real drop
                      * and then jumped straight to done, because the client was
                      * counting photo statuses and THIS RESPONSE LISTS NO
                      * PHOTOS until clustering has run. The jobs were writing
                      * each status as they finished the whole time; we could
                      * not see any of it. An empty determinate bar does not say
                      * "working", it says "stopped".
                      *
                      * `photos_extracted` (ask 24, shipped 2026-10-07) is the
                      * server's own count and is the only extraction signal in
                      * that window. Indeterminate until it has moved a photo,
                      * determinate after -- so the sliding bar is now only
                      * shown when we genuinely do not know how far in we are,
                      * which is the first poll or two.
                      */}
                    {readDone === 0 ? (
                      <span
                        className="k-progress k-progress--busy"
                        style={{ display: 'block', width: '100%' }}
                      >
                        <span className="k-progress-bar" />
                      </span>
                    ) : (
                      <span className="k-progress" style={{ display: 'block', width: '100%' }}>
                        <span
                          className="k-progress-bar k-progress-bar--live"
                          style={{
                            display: 'block',
                            width: `${Math.round((readDone / (data?.photo_count ?? 1)) * 100)}%`,
                          }}
                        />
                      </span>
                    )}
                    <span
                      style={{
                        display: 'block',
                        marginTop: 4,
                        fontSize: 11,
                        color: 'var(--k-fg-4)',
                        fontFamily: 'var(--k-font-mono)',
                      }}
                    >
                      {/* Elapsed is the one number that is honestly moving, and
                          on a multi-minute wait it is the difference between a
                          live page and a dead one. */}
                      {readDone === 0
                        ? `reading ${fmtInt(data?.photo_count ?? 0)} photos · ${readingFor}`
                        : `${fmtInt(readDone)} of ${fmtInt(data?.photo_count ?? 0)} read · ${readingFor}`}
                    </span>
                  </span>
                ) : null}
              </span>
              <div style={{ flex: 1 }} />
              {loose.length > 0 ? (
                <button
                  type="button"
                  className="k-btn k-btn--sm"
                  disabled={busy || clustering}
                  onClick={() => remainder.mutate()}
                >
                  {clustering ? 'Grouping…' : 'Group by capture time'}
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {/*
          * THE THREE PHASES, each with its own clock and its own bar.
          *
          * One status line could not say where the work was, and two of them
          * contradicted each other. Three rows say it plainly -- and each bar
          * claims only what the server actually reports: reading has a real
          * fraction (`photos_extracted`), grouping draws `clustering_percent`
          * (indeterminate until the job reports one), and identifying has not
          * started because the adjuster has not pressed the button.
          *
          * A phase's clock is its own, which is what the owner asked for after
          * a single timer left him unable to tell what it was counting.
          */}
        {/* The grace window from above, given something to say. Without this
            the page sits on a row of zeros while the session's photos
            register -- honest, but it looks like a dead screen. */}
        {zeroPhotos && !emptyHeld ? (
          <section className="k-set-card" style={{ marginBottom: 14 }}>
            <div style={{ padding: '14px 16px', display: 'flex', alignItems: 'center', gap: 10 }}>
              <span className="k-spinner" aria-hidden="true" />
              <span style={{ fontSize: 13, color: 'var(--k-fg-2)' }}>
                Waiting for the upload to land…
              </span>
            </div>
          </section>
        ) : null}

        {!isProcessed &&
        (data?.photo_count ?? 0) > 0 &&
        (readLeft > 0 || groups.length === 0) ? (
          <section className="k-set-card" style={{ marginBottom: 14 }}>
            <div className="k-set-card-hd">Getting your photos ready</div>
            <div
              style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 16 }}
            >
              <PhaseRow
                label="Reading photos"
                state={readingDone ? 'done' : 'active'}
                clock={phaseClock('read')}
                detail={
                  readingDone
                    ? `${fmtInt(data?.photo_count ?? 0)} read`
                    : `${fmtInt(readDone)} of ${fmtInt(data?.photo_count ?? 0)} read`
                }
                frac={
                  (data?.photo_count ?? 0) > 0 ? readDone / (data?.photo_count ?? 1) : null
                }
              />
              <PhaseRow
                label="Grouping into sets"
                state={groupingDone ? 'done' : groupingActive ? 'active' : 'wait'}
                clock={phaseClock('group')}
                detail={
                  groupingDone
                    ? `${fmtInt(groups.length)} ${groups.length === 1 ? 'set' : 'sets'} proposed`
                    : groupingStalled
                      ? 'Longer than a grouping pass usually takes. If it was interrupted it is re-queued automatically — nothing for you to do, and nothing has been lost.'
                      : groupingActive
                        ? groupPct != null
                          ? groupingDetail(groupPct, data ?? {}, fmtInt)
                          : 'By capture time. Progress shows once the pass has started counting.'
                        : 'Starts once every photo has been read.'
                }
                frac={groupingActive && groupPct != null ? groupPct / 100 : null}
              />
              <PhaseRow
                label="Identifying and pricing"
                state="wait"
                clock={null}
                detail="Starts when you press Begin processing. Nothing is identified or priced before that."
                frac={null}
              />
            </div>
          </section>
        ) : null}

        <div className="k-stage-grid2">

          {groups.map((group, si) => (
            <SetCard
              key={group.group_key}
              group={group}
              si={si}
              selected={sel.includes(group.group_key)}
              busy={busy}
              editable={!isProcessed}
              selectable={selectable}
              onToggle={() =>
                setSel((prev) =>
                  prev.includes(group.group_key)
                    ? prev.filter((k) => k !== group.group_key)
                    : [...prev, group.group_key],
                )
              }
              onOpen={(i) => setLightbox({ key: group.group_key, i })}
              onNote={() => setNoteFor(group.group_key)}
              onEject={(photoId) => eject.mutate(photoId)}
              onSplit={() => {
                if (authoredNoteLostOnSplit(group))
                  setConfirmNoteLoss({ kind: 'split', key: group.group_key })
                else split.mutate(group.group_key)
              }}
              onToggleKind={() =>
                reclassify.mutate({
                  key: group.group_key,
                  kind: group.kind === 'item' ? 'context' : 'item',
                })
              }
              onDelete={() => setConfirmDelete([group.group_key])}
            />
          ))}

          {/* Loose photos render as ordinary single-photo cards (amber edge) so
              merge, note and exclude work through controls already learned. */}
          {loose.map((photo) => (
            <LooseCard
              key={photo.id}
              photo={photo}
              selected={selPhotos.includes(photo.id)}
              onToggle={() =>
                setSelPhotos((prev) =>
                  prev.includes(photo.id)
                    ? prev.filter((id) => id !== photo.id)
                    : [...prev, photo.id],
                )
              }
            />
          ))}
        </div>

        <div style={FOOT}>
          <div style={FOOT_NOTE}>
            {isProcessed ? (
              /* It did NOT all become line items, and saying so sent people
                 hunting for lines that were never created. A context or
                 duplicate set promotes to nothing by design -- name that, and
                 name the screen that can still act on it, because this one
                 cannot once it has run. */
              <>
                Already processed — {fmtInt(itemSets.length)} of {fmtInt(groups.length)} sets
                became line items.{' '}
                {groups.length - itemSets.length > 0 ? (
                  <>
                    The other {fmtInt(groups.length - itemSets.length)} were set aside as context
                    shots or duplicates and produced nothing. The grouping is fixed now; to put
                    one of those on the worksheet, open it on the{' '}
                    <Link className="k-link" to={`/claims/${claimId}/photos`}>
                      Photos tab
                    </Link>{' '}
                    and choose <strong>Make this a line item</strong>.
                  </>
                ) : (
                  <>The grouping stays as a record of what was submitted.</>
                )}{' '}
                Corrections to an item happen on its worksheet row.
              </>
            ) : (
              <>
                Grouping is optional — the proposed sets are usually right. Anything you miss can
                still be merged or deleted in the worksheet once Kevin has read the photos. Nothing
                is identified or priced until you begin processing.
              </>
            )}
          </div>
          {/* A processed session gets the LIVE action, not a greyed label of
              what already happened -- disabled styling reads as a broken
              button and drops its fill on hover. */}
          {isProcessed ? (
            <Link to={`/claims/${claimId}`} className="k-btn k-btn--lg">
              Open worksheet · {fmtInt(itemSets.length)} line items →
            </Link>
          ) : (
            <button
              ref={footerGoRef}
              type="button"
              className="k-btn k-btn--lg"
              disabled={!canProcess || process.isPending}
              onClick={beginProcessing}
            >
              {process.isPending
                ? 'Processing…'
                : `Begin processing · ${fmtInt(itemSets.length)} ${itemSets.length === 1 ? 'set' : 'sets'} →`}
            </button>
          )}
        </div>
      </div>

      {/*
        * BEGIN PROCESSING, in reach at any scroll position.
        *
        * A 209-photo session is a very long page and the only way to start the
        * run was to scroll to the bottom of it. Same pill as the selection
        * toolbar on purpose -- one floating-action vocabulary, not two.
        *
        * It yields in both directions rather than stacking: hidden while sets
        * are selected, because that toolbar owns the spot and the adjuster is
        * mid-gesture, and hidden once the real footer button is on screen, so
        * the page never shows the same CTA twice.
        */}
      {!isProcessed && groups.length > 0 && selCount === 0 && !footerGoVisible ? (
        <div className="k-selbar" role="toolbar" aria-label="Processing">
          <span className="k-selbar-n">{fmtInt(itemSets.length)}</span>
          <span className="k-selbar-l">{itemSets.length === 1 ? 'set' : 'sets'} ready</span>
          <div className="k-selbar-div" />
          <button
            type="button"
            className="k-selbar-b k-selbar-b--go"
            disabled={!canProcess || process.isPending}
            onClick={beginProcessing}
          >
            {process.isPending ? 'Processing…' : 'Begin processing →'}
          </button>
        </div>
      ) : null}

      {/* Floating selection toolbar — in reach at any scroll position. */}
      {selCount > 0 ? (
        <div className="k-selbar" role="toolbar" aria-label="Selection actions">
          <span className="k-selbar-n">{selCount}</span>
          <span className="k-selbar-l">{selCount === 1 ? 'set selected' : 'sets selected'}</span>
          <div className="k-selbar-div" />
          <button
            type="button"
            className="k-selbar-b k-selbar-b--go"
            disabled={busy || selCount < 2}
            title={
              selCount < 2
                ? 'Select another set to merge'
                : 'Combine into one set — becomes one line item'
            }
            onClick={() => {
              const lost = authoredNotesLostOnMerge(sel.map(byKey).filter(Boolean) as StagingGroup[])
              if (lost) setConfirmNoteLoss({ kind: 'merge', count: lost })
              else merge.mutate('item')
            }}
          >
            {merge.isPending ? 'Merging…' : 'Merge into one item'}
          </button>
          <button
            type="button"
            className="k-selbar-b"
            disabled={busy || sel.length === 0}
            onClick={() => {
              const keys = sel.filter((key) => byKey(key)?.kind === 'item')
              if (keys.length) excludeSets.mutate(keys)
            }}
          >
            {excludeSets.isPending
              ? `Excluding… ${fmtInt(deleted)} of ${fmtInt(deleteTotal)}`
              : 'Exclude'}
          </button>
          <button
            type="button"
            className="k-selbar-b k-selbar-b--danger"
            disabled={busy || sel.length === 0}
            onClick={() => setConfirmDelete(sel)}
          >
            Delete
          </button>
          <div className="k-selbar-div" />
          <button
            type="button"
            className="k-selbar-x"
            title="Clear selection (Esc)"
            onClick={() => {
              setSel([])
              setSelPhotos([])
            }}
          >
            <Icon d={I.close} size={13} />
          </button>
        </div>
      ) : null}

      {noteTarget ? (
        <StageNoteEditor
          group={noteTarget}
          title={SET_LABEL(groups.findIndex((g) => g.group_key === noteTarget.group_key))}
          saving={note.isPending}
          onClose={() => setNoteFor(null)}
          onSave={(text) => note.mutate({ key: noteTarget.group_key, text })}
        />
      ) : null}

      {lightboxSet && lightbox ? (
        <Lightbox
          group={lightboxSet}
          title={SET_LABEL(groups.findIndex((g) => g.group_key === lightboxSet.group_key))}
          i={Math.min(lightbox.i, lightboxSet.photos.length - 1)}
          onIndex={(i) => setLightbox({ key: lightboxSet.group_key, i })}
          onClose={() => setLightbox(null)}
        />
      ) : null}

      {/*
        * HANDING OFF. Between clicking Process and landing on the processing
        * screen the button went grey and the page did nothing -- and on a
        * 160-set session that POST takes real seconds, so it read as a dead
        * button. This covers the gap, says what is happening and what it
        * costs, and cannot be dismissed: clicking away would leave someone
        * looking at a staging grid that is already being promoted.
        */}
      {process.isPending ? (
        <div className="k-stage-noteover" style={{ cursor: 'progress' }}>
          <div className="k-notemodal" style={{ textAlign: 'center' }}>
            <div style={{ padding: '26px 24px 24px' }}>
              <div style={{ maxWidth: 220, margin: '0 auto 14px' }}>
                <span className="k-progress k-progress--busy" style={{ display: 'block' }}>
                  <span className="k-progress-bar" />
                </span>
              </div>
              <div style={{ fontSize: 15, fontWeight: 600 }}>
                Sending {fmtInt(itemSets.length)}{' '}
                {itemSets.length === 1 ? 'set' : 'sets'} to be identified
              </div>
              <p
                style={{
                  fontSize: 12.5,
                  color: 'var(--k-fg-3)',
                  lineHeight: 1.55,
                  margin: '8px auto 0',
                  maxWidth: 360,
                }}
              >
                Kevin is reading each set and pricing what it finds. This takes a few seconds to
                start, then runs on its own — you will land on a screen that tracks it, and you can
                leave that screen without stopping the work.
              </p>
            </div>
          </div>
        </div>
      ) : null}

      {confirmNoteLoss ? (
        <div className="k-stage-noteover" onClick={() => setConfirmNoteLoss(null)}>
          <div className="k-notemodal" onClick={(e) => e.stopPropagation()}>
            <div className="k-notemodal-hd">
              <div>
                <div className="k-notemodal-t">
                  {confirmNoteLoss.kind === 'merge'
                    ? 'Merging discards both notes'
                    : 'Splitting discards your note'}
                </div>
                <div className="k-notemodal-s">Your own words, not the derived summary</div>
              </div>
            </div>
            <div className="k-notemodal-body">
              <p className="k-notemodal-lede">
                {confirmNoteLoss.kind === 'merge' ? (
                  <>
                    {fmtInt(confirmNoteLoss.count)} of the selected sets carry a note you wrote.
                    There is no way to choose whose words describe the merged set, so all of them
                    are dropped and the summary from the photos returns.
                  </>
                ) : (
                  <>
                    Your note described this set. The photos are about to become separate sets, so
                    it cannot be true of each of them — it is dropped rather than copied onto
                    fragments you never wrote it for.
                  </>
                )}
              </p>
              <p className="k-notemodal-lede">
                On a set Kevin couldn&rsquo;t read, that note is what lets the line be priced.
                Without it the line arrives on the worksheet unpriced.
              </p>
            </div>
            <div className="k-notemodal-ft" style={{ justifyContent: 'flex-end', marginTop: 0 }}>
              <button
                type="button"
                className="k-btn k-btn--ghost"
                onClick={() => setConfirmNoteLoss(null)}
              >
                Keep the note
              </button>
              <button
                type="button"
                className="k-btn"
                disabled={busy}
                onClick={() => {
                  if (confirmNoteLoss.kind === 'merge') merge.mutate('item')
                  else split.mutate(confirmNoteLoss.key)
                  setConfirmNoteLoss(null)
                }}
              >
                {confirmNoteLoss.kind === 'merge' ? 'Merge anyway' : 'Split anyway'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {confirmDelete ? (
        (() => {
          const sets = confirmDelete.map(byKey).filter(Boolean) as StagingGroup[]
          const n = sets.reduce((a, g) => a + g.photos.length, 0)
          /* Every way out is withdrawn while the deletes run. A backdrop click
             used to hide the only progress there is, which left the adjuster
             exactly where this started: watching nothing happen. */
          const dismiss = () => {
            if (!removePhotos.isPending) setConfirmDelete(null)
          }
          return (
            <div className="k-stage-noteover" onClick={dismiss}>
              <div className="k-notemodal" onClick={(e) => e.stopPropagation()}>
                <div className="k-notemodal-hd">
                  <div>
                    <div className="k-notemodal-t" style={{ color: 'var(--k-danger)' }}>
                      Delete {fmtInt(sets.length)} {sets.length === 1 ? 'set' : 'sets'}?
                    </div>
                    <div className="k-notemodal-s">
                      {fmtInt(n)} {n === 1 ? 'photo' : 'photos'}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="k-icon-btn"
                    aria-label="Close"
                    disabled={removePhotos.isPending}
                    onClick={dismiss}
                  >
                    <Icon d={I.close} size={15} />
                  </button>
                </div>
                <div className="k-notemodal-body">
                  <p className="k-notemodal-lede">
                    {fmtInt(n)} {n === 1 ? 'photo' : 'photos'} will be removed from this claim. This
                    cannot be undone. To keep the photos but leave them out of the run, use{' '}
                    <strong style={{ color: 'var(--k-fg-2)' }}>Exclude</strong> instead.
                  </p>
                  {/* A determinate bar, because this is the one long-running
                      action in the app with an exact denominator -- and because
                      a count alone, on a button, read as frozen to the one
                      person who has deleted 400 photos at once. */}
                  {removePhotos.isPending ? (
                    <div style={{ marginTop: 14 }} role="status" aria-live="polite">
                      <div className="k-progress" style={{ width: '100%' }}>
                        <span
                          className="k-progress-bar k-progress-bar--live"
                          style={{
                            width: `${Math.round((deleted / Math.max(1, deleteTotal || n)) * 100)}%`,
                          }}
                        />
                      </div>
                      <p
                        className="k-mono"
                        style={{ margin: '8px 0 0', fontSize: 12, color: 'var(--k-fg-2)' }}
                      >
                        {fmtInt(deleted)} of {fmtInt(deleteTotal || n)} deleted
                      </p>
                      <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--k-fg-3)' }}>
                        Each photo is a separate request, so a large batch takes a minute or two.
                        Leave this open — it keeps going.
                      </p>
                    </div>
                  ) : null}
                </div>
                <div className="k-notemodal-ft">
                  <div style={{ flex: 1 }} />
                  <button
                    type="button"
                    className="k-btn k-btn--ghost"
                    disabled={removePhotos.isPending}
                    onClick={dismiss}
                  >
                    Keep them
                  </button>
                  <button
                    type="button"
                    className="k-btn k-btn--danger"
                    disabled={removePhotos.isPending}
                    onClick={() => removePhotos.mutate(confirmDelete)}
                  >
                    {removePhotos.isPending
                      ? `Deleting… ${fmtInt(deleted)} of ${fmtInt(n)}`
                      : `Delete ${fmtInt(n)} ${n === 1 ? 'photo' : 'photos'}`}
                  </button>
                </div>
              </div>
            </div>
          )
        })()
      ) : null}

      {/* Only when photos would be left out (see beginProcessing). */}
      {confirmProcess ? (
        <div className="k-stage-noteover" onClick={() => setConfirmProcess(false)}>
          <div className="k-notemodal k-procmodal" onClick={(e) => e.stopPropagation()}>
            <div className="k-notemodal-hd">
              <div>
                <div className="k-notemodal-t">
                  {leftOut === 1 ? '1 photo won’t be processed' : `${fmtInt(leftOut)} photos won’t be processed`}
                </div>
                <div className="k-procmodal-s">
                  The other {fmtInt(itemSets.length)} {itemSets.length === 1 ? 'set is' : 'sets are'}{' '}
                  ready to become line items.
                </div>
              </div>
              <button
                type="button"
                className="k-icon-btn"
                aria-label="Close"
                onClick={() => setConfirmProcess(false)}
              >
                <Icon d={I.close} size={15} />
              </button>
            </div>

            <div className="k-procmodal-body">
              {reading ? (
                <Alert
                  tone="wait"
                  title={
                    reading === 1
                      ? 'Kevin is still reading 1 photo'
                      : `Kevin is still reading ${fmtInt(reading)} photos`
                  }
                >
                  Processing now leaves {reading === 1 ? 'it' : 'them'} off the
                  worksheet. Wait a moment and {reading === 1 ? 'it' : 'they'} can
                  be grouped.
                </Alert>
              ) : null}
              {loose.length ? (
                <Alert
                  tone="info"
                  title={
                    loose.length === 1 ? '1 photo isn’t in a set' : `${fmtInt(loose.length)} photos aren’t in a set`
                  }
                >
                  {loose.length === 1 ? 'It' : 'They'} won’t become a line item. Group{' '}
                  {loose.length === 1 ? 'it' : 'them'} first to include {loose.length === 1 ? 'it' : 'them'}.
                </Alert>
              ) : null}
              <p className="k-procmodal-note">Nothing is deleted — every photo stays on the claim.</p>
            </div>

            <div className="k-procmodal-ft">
              <button
                type="button"
                className="k-btn k-btn--ghost"
                onClick={() => setConfirmProcess(false)}
              >
                {reading ? 'Wait for them' : 'Go back and group'}
              </button>
              <button
                type="button"
                className="k-btn"
                disabled={process.isPending}
                onClick={() => process.mutate()}
              >
                {process.isPending ? 'Processing…' : 'Process anyway'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}


function Frame({
  photo,
  n,
  showN,
  onOpen,
  onEject,
}: {
  photo: StagingPhoto
  n: number
  showN: boolean
  onOpen: () => void
  /** Only on sets of more than one: pulls this photo into a set of its own. */
  onEject?: () => void
}) {
  const { ref, src, onError } = useThumb<HTMLButtonElement>(photo.id)
  return (
    <span className="k-stageset-frame-wrap">
      <button
        type="button"
        className="k-stageset-frame"
        ref={ref}
        onClick={onOpen}
        title={photo.note ? `${photo.note} — click to open` : 'Click to open'}
      >
        {src ? (
          <img src={src} onError={onError} alt="" style={FILL_IMG} loading="lazy" decoding="async" />
        ) : (
          <span className="k-stageset-skel" aria-label="Loading thumbnail" />
        )}
        {showN ? <span className="k-stage-frame-n">{n}</span> : null}
      </button>
      {onEject ? (
        <button
          type="button"
          className="k-stage-eject"
          title="This photo does not belong with the others — move it to its own set"
          aria-label="Move this photo to its own set"
          onClick={(e) => {
            e.stopPropagation()
            onEject()
          }}
        >
          <Icon d={I.close} size={10} />
        </button>
      ) : null}
    </span>
  )
}

function SetCard({
  group,
  si,
  selected,
  busy,
  selectable,
  editable,
  onToggle,
  onOpen,
  onNote,
  onSplit,
  onToggleKind,
  onDelete,
  onEject,
}: {
  group: StagingGroup
  si: number
  selected: boolean
  busy: boolean
  selectable: boolean
  editable: boolean
  onToggle: () => void
  onOpen: (i: number) => void
  onNote: () => void
  onSplit: () => void
  onToggleKind: () => void
  onDelete: () => void
  onEject: (photoId: number) => void
}) {
  const isCtx = group.kind !== 'item'
  const cls = [
    'k-stageset',
    selected ? 'k-stageset--sel' : '',
    isCtx ? 'k-stageset--ctx' : '',
    group.photos.length > 2 ? 'k-stageset--wide' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className={cls} data-set={group.group_key}>
      <div className="k-stageset-media">
        {group.photos.map((photo, i) => (
          <Frame
            key={photo.id}
            photo={photo}
            n={i + 1}
            showN={group.photos.length > 1}
            onOpen={() => onOpen(i)}
            onEject={group.photos.length > 1 ? () => onEject(photo.id) : undefined}
          />
        ))}
        {selectable ? (
          <button
            type="button"
            className="k-stage-check k-stage-check--float"
            data-on={selected || undefined}
            aria-label={`Select ${SET_LABEL(si)}`}
            onClick={onToggle}
          >
            {selected ? <Icon d={I.check} size={12} /> : null}
          </button>
        ) : null}
        {/* WHICH kind, not just "excluded". `kind` is a classification, not
            an identity, so naming it does not breach rule 23 the way `reason`
            would -- reason can carry an item name, which is why it is not
            rendered on this pre-Vision screen. Two sets greyed out for
            different causes used to read identically. */}
        {isCtx ? (
          <span className="k-stageset-ctxtag">
            {group.kind === 'duplicate' ? 'Duplicate' : 'Context shot'}
          </span>
        ) : null}
      </div>

      <div className="k-stageset-body">
        <div className="k-stage-rowhd">
          <span className="k-stage-rowt">{SET_LABEL(si)}</span>
          {group.room ? <span className="k-stage-rowtime">{group.room}</span> : null}
          <div style={{ flex: 1 }} />
          {group.photos.length > 1 ? (
            <Badge tone="accent">{group.photos.length} → 1 item</Badge>
          ) : (
            <Badge tone="quiet">1 photo</Badge>
          )}
        </div>

        {/* Raw capture metadata ONLY -- no item names, makes or models, so a
            machine's guess cannot anchor the adjuster's read of the set before
            they have reviewed it. `reason` and `suggested_description` both
            carry identities and are deliberately not rendered here;
            `vision_fallback` is a boolean, not an identity, so it is.
            The design prints filenames and "2 photos - 4s apart" in these two
            slots; StagingPhoto carries neither `filename` nor `taken_at` yet
            (backend ask 14), so a single-photo set prints NOTHING rather than
            restating the "1 photo" badge one line below it. */}
        {(() => {
          // `filename` is null forever on anything uploaded before it was
          // captured, so the line degrades to the count rather than vanishing
          // or printing an empty separator run.
          const names = photoFilenames(group.photos)
          if (names.length === group.photos.length && names.length > 0) {
            return <div className="k-stage-rowfiles">{names.join('  ·  ')}</div>
          }
          if (group.photos.length > 1) {
            return (
              <div className="k-stage-rowfiles">
                {group.photos.length} photos · grouped by capture time
              </div>
            )
          }
          return null
        })()}

        {/* Kevin could not read this set. Neutral by construction -- a fact
            about whether clustering validated, never an item name -- and
            ACTIONABLE right here: at promote, only a barcode or a note the
            adjuster wrote can price it. Miss this and the line arrives on the
            worksheet unpriced. */}
        {group.vision_fallback && !isCtx ? (
          <button
            type="button"
            className="k-stage-rowreason k-stage-fallback"
            onClick={editable ? onNote : undefined}
            disabled={!editable}
            title={
              editable
                ? 'Add a note so Kevin can price this'
                : 'Kevin could not read this set'
            }
          >
            <Icon d={I.warn} size={11} />
            <span>
              Kevin couldn&rsquo;t read this one.
              {hasPricingNote(group)
                ? ' Your note will be used to price it.'
                : editable
                  ? ' Add a note and it can still be priced.'
                  : ''}
            </span>
          </button>
        ) : null}

        {group.note ? (
          <button
            type="button"
            className="k-stage-notechip"
            disabled={!editable}
            title={
              editable
                ? group.note_source === 'derived'
                  ? 'Written in the field — edit note'
                  : 'Edit note'
                : 'Sent with these photos when they were processed'
            }
            onClick={editable ? onNote : undefined}
          >
            <Icon d={I.edit} size={10} />
            <span>{group.note}</span>
          </button>
        ) : null}

        {/* Withdrawn, not disabled: excluding a set that is already a line item
            would either do nothing or describe a grouping the worksheet no
            longer follows. `editable` is false once the session is promoted. */}
        {editable ? (
        <div className="k-stageset-acts">
          {!group.note ? (
            <button
              type="button"
              className="k-stage-act"
              disabled={busy}
              onClick={onNote}
              title="Add identification detail sent with these photos"
            >
              <Icon d={I.plus} size={11} /> Note
            </button>
          ) : null}
          {group.photos.length > 1 ? (
            <button
              type="button"
              className="k-stage-act"
              disabled={busy}
              onClick={onSplit}
              title="Split into one set per photo. They stay here, in capture order."
            >
              Split apart
            </button>
          ) : null}
          <button
            type="button"
            className={'k-stage-act' + (isCtx ? ' k-stage-act--on' : '')}
            disabled={busy}
            onClick={onToggleKind}
            title={
              isCtx
                ? 'Put this set back into the run'
                : 'Leave out of processing. The photos stay on the claim but produce no line item.'
            }
          >
            {isCtx ? 'Include' : 'Exclude'}
          </button>
          {/* Delete removes the PHOTOS from the claim. Only reachable before
              processing -- the API refuses a promoted photo, and so do we. */}
          <button
            type="button"
            className="k-stage-act k-stage-act--danger"
            disabled={busy}
            title="Delete these photos from the claim"
            onClick={onDelete}
          >
            <Icon d={I.trash} size={12} />
          </button>
        </div>
        ) : null}
      </div>
    </div>
  )
}

function LooseCard({
  photo,
  selected,
  onToggle,
}: {
  photo: StagingPhoto
  selected: boolean
  onToggle: () => void
}) {
  const { ref, src, onError } = useThumb<HTMLDivElement>(photo.id)
  return (
    <div className={'k-stageset k-stageset--loose' + (selected ? ' k-stageset--sel' : '')}>
      <div className="k-stageset-media" ref={ref}>
        <span className="k-stageset-frame">
          {src ? (
            <img src={src} onError={onError} alt="" style={FILL_IMG} loading="lazy" decoding="async" />
          ) : (
            <span className="k-stageset-skel" />
          )}
        </span>
        <button
          type="button"
          className="k-stage-check k-stage-check--float"
          data-on={selected || undefined}
          aria-label="Select photo"
          onClick={onToggle}
        >
          {selected ? <Icon d={I.check} size={12} /> : null}
        </button>
      </div>
      <div className="k-stageset-body">
        <div className="k-stage-rowhd">
          <span className="k-stage-rowt">Loose photo</span>
          <div style={{ flex: 1 }} />
          <Badge tone="warn">Not in a set</Badge>
        </div>
        <div className="k-stage-rowfiles">Arrived after grouping ran</div>
        {photo.note ? <div className="k-stage-rowreason">{photo.note}</div> : null}
      </div>
    </div>
  )
}

function StageNoteEditor({
  group,
  title,
  saving,
  onClose,
  onSave,
}: {
  group: StagingGroup
  title: string
  saving: boolean
  onClose: () => void
  onSave: (text: string | null) => void
}) {
  // Branch on note_source, NEVER on the text: a derived summary is read-only
  // context; the adjuster's own sentence is the one editable slot.
  const derived = group.note_source === 'derived'
  const [text, setText] = useState(derived ? '' : (group.note ?? ''))
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    ref.current?.focus()
  }, [])

  const commit = () => onSave(text.trim().slice(0, NOTE_MAX) || null)
  const left = NOTE_MAX - text.length

  return (
    <div className="k-stage-noteover" onClick={onClose}>
      <div className="k-notemodal" onClick={(e) => e.stopPropagation()}>
        <div className="k-notemodal-hd">
          <div>
            <div className="k-notemodal-t">Additional identification</div>
            <div className="k-notemodal-s">
              {title} · {group.photos.length} {group.photos.length === 1 ? 'photo' : 'photos'} · one
              item
            </div>
          </div>
          <button type="button" className="k-icon-btn" aria-label="Close" onClick={onClose}>
            <Icon d={I.close} size={15} />
          </button>
        </div>

        <div className="k-notemodal-body">
          <p className="k-notemodal-lede">
            Tell Kevin what it is looking at. On a set Kevin could not identify, this becomes the
            search query — it helps identify the item and never affects the price.
          </p>

          {derived && group.note ? (
            <div className="k-notemodal-derived">
              <span className="k-notemodal-derived-l">From the field notes on these photos</span>
              <span className="k-notemodal-derived-b">{group.note}</span>
              {/(…|\.\.\.)$/.test(group.note) ? (
                <span
                  className="k-notemodal-derived-l"
                  style={{ textTransform: 'none', letterSpacing: 0 }}
                >
                  Summary truncated — the full notes are on each photo.
                </span>
              ) : null}
            </div>
          ) : null}

          <div className="k-notemodal-field">
            <textarea
              ref={ref}
              className="k-notemodal-area"
              value={text}
              maxLength={NOTE_MAX}
              placeholder="Anything that helps identify this item"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) commit()
                if (e.key === 'Escape') onClose()
              }}
            />
            <span className={'k-notemodal-count' + (left < 20 ? ' k-notemodal-count--near' : '')}>
              {left}
            </span>
          </div>
        </div>

        <div className="k-notemodal-ft">
          {group.note && !derived ? (
            <button
              type="button"
              className="k-stage-act k-stage-act--danger"
              title="The summary from the photo notes comes back"
              onClick={() => onSave(null)}
            >
              Remove note
            </button>
          ) : (
            <span />
          )}
          <div style={{ flex: 1 }} />
          <span className="k-notemodal-kbd">⌘↵</span>
          <button type="button" className="k-btn k-btn--ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="k-btn" disabled={saving || !text.trim()} onClick={commit}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  )
}

function Lightbox({
  group,
  title,
  i,
  onIndex,
  onClose,
}: {
  group: StagingGroup
  title: string
  i: number
  onIndex: (i: number) => void
  onClose: () => void
}) {
  const photo = group.photos[i]
  const { ref, src, onError } = useThumb<HTMLDivElement>(photo.id)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft' && i > 0) onIndex(i - 1)
      if (e.key === 'ArrowRight' && i < group.photos.length - 1) onIndex(i + 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [i, group.photos.length, onIndex])

  return (
    <div className="k-stage-noteover" onClick={onClose}>
      <div className="k-stage-lb" onClick={(e) => e.stopPropagation()}>
        <div className="k-stage-lb-hd">
          <span className="k-stage-rowt">{title}</span>
          {photo.room ? <span className="k-stage-rowtime">{photo.room}</span> : null}
          <div style={{ flex: 1 }} />
          <span className="k-stage-rowtime">
            {i + 1} of {group.photos.length}
          </span>
          <button type="button" className="k-icon-btn" title="Close" onClick={onClose}>
            <Icon d={I.close} size={14} />
          </button>
        </div>

        <div className="k-stage-lb-img" ref={ref}>
          {src ? (
            <img src={src} onError={onError} alt="Raw capture" style={{ ...FILL_IMG, objectFit: 'contain' }} />
          ) : (
            <span className="k-stageset-skel" />
          )}
          {group.photos.length > 1 ? (
            <>
              <button
                type="button"
                className="k-lb-nav k-lb-nav--prev"
                title="Previous photo"
                disabled={i === 0}
                onClick={() => onIndex(i - 1)}
              >
                <Icon d={I.chevleft} size={20} />
              </button>
              <button
                type="button"
                className="k-lb-nav k-lb-nav--next"
                title="Next photo"
                disabled={i >= group.photos.length - 1}
                onClick={() => onIndex(i + 1)}
              >
                <Icon d={I.chevright} size={20} />
              </button>
            </>
          ) : null}
        </div>

        <div className="k-stage-lb-ft">
          Nothing has been identified yet — this is the raw capture.{' '}
          {group.photos.length > 1
            ? `All ${group.photos.length} frames in this set become one line item.`
            : 'This set becomes one line item.'}
          {photo.note ? ` · ${photo.note}` : ''}
        </div>
      </div>
    </div>
  )
}
