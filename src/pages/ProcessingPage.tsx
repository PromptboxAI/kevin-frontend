import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import AppHeader from '../components/AppHeader'
import ClaimMissing from '../components/ClaimMissing'
import { I, Icon } from '../components/Icon'
import { ApiError, api } from '../lib/api'
import { fmtInt, fmtUSD } from '../lib/format'
import { fetchAllClaimItems } from '../lib/claim-items-all'
import KevinMark from '../components/KevinMark'
import { isPdfUrl } from '../lib/receipt-rules'
import { useThumb } from '../lib/thumbnails'
import { fetchAllClaimPhotos } from '../lib/photos'
import type { ClaimItem, ClaimSummary, StatusCounts } from '../lib/types'

/**
 * Kevin working, while it works.
 *
 * Before this screen, Process dropped the adjuster straight onto the worksheet
 * and rows filled in silently. After a 52-set run that is a long unexplained
 * wait whose first impression is an inventory that looks wrong because it is
 * half-built.
 *
 * Every figure here is the REAL tally from `status_counts` on the claim. The
 * design's `processing.jsx` is a 90-second animation driven by wall time --
 * deliberately not ported, because a progress bar that is lying is worse than
 * no progress bar. There is no per-claim jobs endpoint; `/v1/jobs/*` is
 * admin-only worker health.
 */

/**
 * The run this screen is watching, handed over by staging's Process.
 *
 * `before` is the claim's tallies read just before the run started, so every
 * figure below can be THIS run's -- the lines already on the claim are not
 * part of it. A direct visit (no state) falls back to the claim-wide tally.
 */
export type ProcessingRun = {
  created: number
  skipped: number
  before: StatusCounts | null
}

/**
 * The item's photo, or a placeholder holding its place.
 *
 * The design leads every feed row with one, and the port dropped it: watching
 * descriptions scroll past tells you the machine is alive, watching your own
 * photographs resolve tells you it is reading the right things. A line that is
 * going to be wrong is usually obvious from the picture first.
 *
 * Never collapses to nothing -- a row that sometimes has a tile and sometimes
 * does not makes the list jump while it fills.
 */
function FeedThumb({ photoId, size = 36 }: { photoId?: number; size?: number }) {
  if (photoId == null) return <ThumbBox size={size} />
  return <ThumbImg photoId={photoId} size={size} />
}

const thumbBox = (size: number): React.CSSProperties => ({
  width: size,
  height: size,
  flex: '0 0 auto',
  borderRadius: 5,
  overflow: 'hidden',
  background: 'var(--k-bg-3)',
  border: '1px solid var(--k-line)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
})

/**
 * THE MARK, not a broken image — and not an empty grey square either.
 *
 * A line produced from a RECEIPT has a receipt where its photo would be, and
 * a receipt is often a PDF: the signed URL serves application/pdf, an <img>
 * draws the browser's torn-page glyph, and the adjuster reads "broken" on a
 * row that priced perfectly. Owner, 2026-12-03: "when a receipt is uploaded
 * we should have our K logo instead of a broken image."
 *
 * Three cases, one answer, because at 36px they are indistinguishable anyway:
 * no photo at all, a PDF, and a thumbnail that has given up. The bigger
 * surfaces (the Photos tab, the item drawer) keep ReceiptPdfTile, which has
 * the room to say "Receipt (PDF) · opens in a new tab".
 *
 * `size * 0.62` so the mark sits inside the tile with air around it rather
 * than filling it corner to corner.
 */
function ThumbBox({ size }: { size: number }) {
  return (
    <div style={thumbBox(size)}>
      <KevinMark size={Math.round(size * 0.62)} title="No photo on this line" />
    </div>
  )
}

function ThumbImg({ photoId, size }: { photoId: number; size: number }) {
  const { ref, src, onError, failed } = useThumb<HTMLDivElement>(photoId)
  // A PDF never needs the <img> round-trip to tell us it will not draw.
  const drawable = src !== null && !isPdfUrl(src)
  return (
    <div ref={ref} style={thumbBox(size)}>
      {drawable ? (
        <img
          src={src}
          alt=""
          onError={onError}
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
        />
      ) : src !== null || failed ? (
        <KevinMark size={Math.round(size * 0.62)} title="No preview for this file" />
      ) : null /* still loading: an empty tile, not a mark that implies nothing is coming */}
    </div>
  )
}

/** Polling is cheap, but not free -- back off once the burst is over. */
function pollDelay(elapsedMs: number): number {
  if (elapsedMs < 30_000) return 2000
  if (elapsedMs < 120_000) return 4000
  return 8000
}

/** A run that has not moved in this long is stuck, not slow. */
const STALL_MS = 90_000

/** How many resolved lines the feed keeps on screen. */
const FEED_MAX = 40

export default function ProcessingPage() {
  const { claimId = '' } = useParams()
  const navigate = useNavigate()
  const startedAt = useRef(Date.now())
  const [delay, setDelay] = useState(2000)
  /** Last time the done-count actually changed. */
  const lastProgressAt = useRef(Date.now())
  const lastDone = useRef(-1)

  const claim = useQuery({
    queryKey: ['claim', claimId],
    queryFn: () => api.get<ClaimSummary>(`/v1/claims/${encodeURIComponent(claimId)}`),
    refetchInterval: delay,
    retry: (count, err) => !(err instanceof ApiError && err.isMissing) && count < 2,
  })

  /**
   * THE LIVE FEED — lines appearing as they resolve.
   *
   * The design has one and the port dropped it, leaving a counter: "47 of 161
   * priced" tells you the machine is alive and nothing about what it is
   * finding. Watching the actual items land is the difference between waiting
   * and seeing your claim get built, and it is the first chance to notice
   * Vision is reading things wrongly — before 160 rows exist.
   *
   * Built from a DIFF, not from a timestamp. Items are all created at promote
   * time, so `created_at` orders them by nothing useful; what changes as a line
   * resolves is its `status`. Each poll, any item that has reached a terminal
   * state since the last poll is pushed onto the front of the feed. That makes
   * "newest on top" literally true, with no new field from the backend.
   */
  const feedQuery = useQuery({
    queryKey: ['processing-feed', claimId],
    /*
     * PAGED, not the first 100.
     *
     * `limit=100` was silently truncating the read: on a 158-item run the
     * resolved lines can sit entirely past the first page, so the feed showed
     * "waiting for the first line" while the counter beside it said 26 were
     * priced. The two numbers came from different reads of the same claim and
     * only one of them was complete.
     *
     * Same cap, same symptom, as the worksheet and the photos tab -- which is
     * why the paging lives in one shared fetcher rather than being rewritten
     * per screen.
     */
    queryFn: () => fetchAllClaimItems(claimId),
    refetchInterval: delay,
    enabled: !!claimId,
  })

  const seen = useRef<Set<number>>(new Set())
  const [feed, setFeed] = useState<ClaimItem[]>([])
  useEffect(() => {
    const items = feedQuery.data?.items ?? []
    if (items.length === 0) return
    const landed = items.filter((i) => i.status !== 'processing' && !seen.current.has(i.id))
    if (landed.length === 0) return
    for (const i of landed) seen.current.add(i.id)
    // Newest first, and bounded: this runs for minutes on a large claim and an
    // unbounded list would grow a DOM node per line for the whole run.
    setFeed((prev) => [...landed.reverse(), ...prev].slice(0, FEED_MAX))
  }, [feedQuery.data])

  /**
   * ONE READ for every thumbnail on the page.
   *
   * The list payload carries no photo reference -- `photos` is on the item
   * DETAIL -- so a thumbnail per row would be a request per row, which on a
   * 158-line run is 158 requests to decorate a feed. The claim's photo index
   * gives the same mapping in a single call, and `useThumb` then batches the
   * signing for whichever tiles actually scroll into view.
   */
  const photoIndex = useQuery({
    queryKey: ['claim-photo-index', claimId],
    queryFn: () =>
      fetchAllClaimPhotos(claimId),
    enabled: !!claimId,
    staleTime: 60_000,
  })
  const photoFor = useMemo(() => {
    const m = new Map<number, number>()
    for (const p of photoIndex.data?.photos ?? []) {
      if (p.item_id != null && !m.has(p.item_id)) m.set(p.item_id, p.photo_id)
    }
    return m
  }, [photoIndex.data])

  const run = (useLocation().state as { run?: ProcessingRun } | null)?.run ?? null
  const all = claim.data?.status_counts
  /** This run's share of a bucket: now, minus what was there before it. */
  const mine = (k: keyof StatusCounts) =>
    run?.before ? Math.max(0, (all?.[k] ?? 0) - run.before[k]) : (all?.[k] ?? 0)
  const counts: StatusCounts | undefined = all && {
    processing: all.processing,
    completed: mine('completed'),
    needs_manual: mine('needs_manual'),
    failed: mine('failed'),
    overridden: mine('overridden'),
  }
  const inFlight = counts?.processing ?? 0
  // Everything that has reached a terminal state. needs_manual is DONE, not
  // failed: it is a line waiting on a human, which is a normal outcome.
  const finished =
    (counts?.completed ?? 0) +
    (counts?.needs_manual ?? 0) +
    (counts?.failed ?? 0) +
    (counts?.overridden ?? 0)
  const total = run?.before ? run.created : finished + inFlight
  const settled = Math.min(finished, total)
  const pct = total > 0 ? Math.round((settled / total) * 100) : 0
  const done = total > 0 && (settled >= total || inFlight === 0)
  /** A run that made no line items -- said plainly, never "0 of 0 priced". */
  const nothingNew = run !== null && run.created === 0

  useEffect(() => {
    setDelay(pollDelay(Date.now() - startedAt.current))
    if (settled !== lastDone.current) {
      lastDone.current = settled
      lastProgressAt.current = Date.now()
    }
  }, [settled, claim.dataUpdatedAt])

  const stalled = !done && Date.now() - lastProgressAt.current > STALL_MS

  // Hand off on its own once the work is finished. The adjuster asked for an
  // inventory, not for a progress screen.
  useEffect(() => {
    if (!done) return
    const t = setTimeout(() => navigate(`/claims/${claimId}`, { replace: true }), 1400)
    return () => clearTimeout(t)
  }, [done, claimId, navigate])

  if (claim.error instanceof ApiError && claim.error.isMissing) {
    return <ClaimMissing claimId={claimId} />
  }

  /**
   * Outcome buckets, in the design's colour semantics.
   *
   * AMBER IS NOT USED HERE. Rule 6 reserves it for special-limits classes, and
   * a `needs_manual` line is not a warning -- it is a normal terminal state
   * waiting on a human price (rule 12). Colouring it amber would teach the
   * adjuster that amber means "unpriced", which is exactly the signal the
   * worksheet needs it NOT to mean.
   */
  /**
   * THE STAGE BAR, ported from the design's `processing.jsx`.
   *
   * Five stages, because `.k-stage-bar` is a nine-track grid -- five stages and
   * four connectors -- and a sixth would break the layout rather than wrap.
   *
   * The API does NOT separate identification from pricing: a line is
   * `processing` until it is not. So the first three stages are marked done
   * from a fact we actually have -- the line EXISTS, which means its set was
   * uploaded, extracted and identified -- and only the pricing stage is shown
   * as active. Splitting `processing` into two moving sub-phases would be
   * inventing progress, which is the one thing this screen must not do.
   */
  const lineCount = settled + inFlight
  const stages: { label: string; count: number; state: 'done' | 'active' | 'todo' }[] = [
    { label: 'Uploaded', count: total, state: 'done' },
    { label: 'Photos extracted', count: total, state: 'done' },
    { label: 'Identifying items', count: lineCount, state: lineCount > 0 ? 'done' : 'active' },
    {
      label: 'Pricing comps',
      count: settled,
      state: done ? 'done' : inFlight > 0 ? 'active' : 'todo',
    },
    { label: 'Ready for review', count: done ? total : 0, state: done ? 'done' : 'todo' },
  ]

  /** Lines the server is still working on, for the "Now scanning" rail. */
  const scanning = (feedQuery.data?.items ?? []).filter((i) => i.status === 'processing')

  const rows: [string, number, 'ok' | 'neutral' | 'danger'][] = [
    ['Priced', counts?.completed ?? 0, 'ok'],
    ['Needs your price', counts?.needs_manual ?? 0, 'neutral'],
    ['You overrode', counts?.overridden ?? 0, 'neutral'],
    ['Failed', counts?.failed ?? 0, 'danger'],
  ]

  if (nothingNew) {
    return (
      <div className="k-intake">
        <AppHeader />
        <div className="k-intake-body">
          <section className="k-proc-hero">
            <h1 className="k-proc-h1">No new line items</h1>
            <p className="k-proc-sub" style={{ maxWidth: 560 }}>
              This upload didn’t add anything to the worksheet
              {run.skipped
                ? ` — ${fmtInt(run.skipped)} ${run.skipped === 1 ? 'photo was' : 'photos were'} in no set`
                : ''}
              . Nothing already on the claim changed, and every photo stays on it.
            </p>
            <div className="k-proc-cta" style={{ marginTop: 22 }}>
              <Link to={`/claims/${claimId}`} className="k-btn k-btn--lg">
                Open worksheet →
              </Link>
            </div>
          </section>
        </div>
      </div>
    )
  }

  return (
    <div className="k-intake">
      <AppHeader />

      <div className="k-intake-body">
        <section className="k-proc-hero">
          {/* The dot has always carried the state's colour -- navy working,
              mint done -- while the words beside it stayed grey, so the one
              line saying what is happening was the quietest thing on screen. */}
          <div className={`k-proc-eyebrow${done ? ' k-proc-eyebrow--done' : ''}`}>
            <span className={`k-pulse ${done ? 'k-pulse--done' : ''}`} />
            <span>{done ? 'Kevin finished' : 'Kevin is working'}</span>
          </div>

          <h1 className="k-proc-h1">
            <span
              className="k-mono"
              style={{
                color: 'var(--k-accent)',
                fontWeight: 600,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {fmtInt(settled)}
            </span>
            <span style={{ color: 'var(--k-fg-3)' }}> of </span>
            <span className="k-mono" style={{ color: 'var(--k-fg)' }}>
              {fmtInt(total)}
            </span>
            <span style={{ color: 'var(--k-fg-3)' }}>
              {' '}
              {run?.before ? 'new ' : ''}
              {total === 1 ? 'item' : 'items'} priced
            </span>
          </h1>

          <p className="k-proc-sub">
            <span className="k-mono">{pct}%</span> complete
            {inFlight > 0 ? (
              <>
                {' '}
                · <span className="k-mono">{fmtInt(inFlight)}</span> still pricing
              </>
            ) : null}
            {claim.data?.total_rcv ? <> · {fmtUSD(claim.data.total_rcv)} so far</> : null}
          </p>

          <div className="k-stage-bar" style={{ marginTop: 18 }}>
            {stages.map((st, i) => (
              <Fragment key={st.label}>
                <div
                  className="k-stage"
                  data-on={st.state !== 'todo' ? 'true' : undefined}
                  data-active={st.state === 'active' ? 'true' : undefined}
                >
                  <span className={`k-stage-i ${st.state === 'active' ? 'k-stage-i--active' : ''}`}>
                    {st.state === 'done' ? <Icon d={I.check} size={10} stroke={2.5} /> : null}
                    {st.state === 'active' ? <span className="k-pulse k-pulse--sm" /> : null}
                  </span>
                  <span
                    style={
                      st.state === 'done'
                        ? { color: 'var(--k-fg)' }
                        : st.state === 'active'
                          ? { color: 'var(--k-accent)', fontWeight: 600 }
                          : { color: 'var(--k-fg-4)' }
                    }
                  >
                    {st.label}
                  </span>
                  <span className="k-stage-c">{fmtInt(st.count)}</span>
                </div>
                {i < stages.length - 1 ? (
                  <div
                    className={`k-stage-conn ${
                      stages[i + 1].state !== 'todo' ? 'k-stage-conn--done' : ''
                    }`}
                  />
                ) : null}
              </Fragment>
            ))}
          </div>

          <div className="k-proc-cta" style={{ marginTop: 22 }}>
            {/* Rows exist as they land, so the worksheet is useful before the
                run ends. Never blocked -- waiting is the adjuster's choice. */}
            <Link to={`/claims/${claimId}`} className="k-btn k-btn--lg">
              {done
                ? 'Open worksheet →'
                : settled > 0
                  ? `Open worksheet so far (${fmtInt(settled)}) →`
                  : 'Open worksheet →'}
            </Link>
            <span style={{ fontSize: 12, color: 'var(--k-fg-4)' }}>
              {done
                ? 'Taking you there…'
                : 'Pricing continues if you leave this page or close the tab.'}
            </span>
          </div>
        </section>

        {/* TWO COLUMNS, as the design has it: what has landed on the left, what
            is still moving on the right. One column meant the feed and the
            outcome tally pushed the in-flight work off the bottom of the page.
            No widths here -- they belong to the .k-proc-grid tracks. */}
        <div className="k-proc-grid">
          <section className="k-proc-feed">
            <div className="k-proc-sec-hd">
              <span>Live feed</span>
              <span style={{ fontSize: 11, color: 'var(--k-fg-4)' }}>
                Items as they resolve · newest on top
              </span>
            </div>
            <div className="k-proc-feed-list">
              {feed.length === 0 ? (
                <div
                  style={{
                    padding: '22px 14px',
                    textAlign: 'center',
                    fontSize: 12,
                    color: 'var(--k-fg-4)',
                    fontFamily: 'var(--k-font-mono)',
                  }}
                >
                  {done ? 'Nothing landed in this run.' : 'Waiting for the first line…'}
                </div>
              ) : (
                feed.map((it) => (
                  <div key={it.id} className="k-feed-row">
                    <FeedThumb photoId={photoFor.get(it.id)} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div
                        style={{
                          fontSize: 12.5,
                          fontWeight: 500,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {/* Rule 2b: a no_query line arrives with an EMPTY
                            description. That is a blank to be typed into, not
                            an error, so it reads as one. */}
                        {it.description?.trim() || 'Not identified — describe it on the worksheet'}
                      </div>
                      <div
                        style={{
                          display: 'flex',
                          gap: 6,
                          marginTop: 3,
                          fontSize: 11,
                          color: 'var(--k-fg-4)',
                        }}
                      >
                        {it.make_mfr ? <span>{it.make_mfr}</span> : null}
                        {it.model_number ? <span className="k-mono">{it.model_number}</span> : null}
                        {it.category ? <span>{it.category}</span> : null}
                      </div>
                    </div>
                    {/* Rule 12: an unpriced line is BLANK, not badged. */}
                    <span
                      className="k-mono"
                      style={{
                        fontSize: 12.5,
                        fontWeight: 600,
                        color: it.rcv_total_incl == null ? 'var(--k-fg-4)' : 'var(--k-fg)',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {it.rcv_total_incl == null ? '—' : fmtUSD(it.rcv_total_incl)}
                    </span>
                  </div>
                ))
              )}
            </div>
          </section>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 20, minWidth: 0 }}>
            <section className="k-proc-now">
              <div className="k-proc-sec-hd">
                <span>Now scanning</span>
                {/*
                  * `inFlight`, NOT `scanning.length`. The rail counted the
                  * processing rows in the feed PAGE while the hero counted
                  * them from `counts`, so one screen showed "130 still
                  * pricing" and "132 in flight" for the same thing. The list
                  * below is capped at 8 regardless, so this number was always
                  * describing the total -- it just wasn't the same total.
                  */}
                {inFlight > 0 ? (
                  <span className="k-mono" style={{ fontSize: 11, color: 'var(--k-fg-4)' }}>
                    {fmtInt(inFlight)} in flight
                  </span>
                ) : null}
              </div>
              <div style={{ padding: 4 }}>
                {scanning.length === 0 ? (
                  <div
                    style={{
                      padding: '18px 14px',
                      textAlign: 'center',
                      fontSize: 12,
                      color: 'var(--k-fg-4)',
                    }}
                  >
                    {/* The header reads from `counts` and the list from the
                        feed page, so the list can be empty while the count is
                        not. That is a page that hasn't caught up, not an idle
                        engine, and saying "nothing in flight" under "132 in
                        flight" reads as a bug. */}
                    {done
                      ? 'Nothing left to scan.'
                      : inFlight > 0
                        ? 'Fetching the current batch\u2026'
                        : 'Nothing in flight right now.'}
                  </div>
                ) : (
                  /* Capped: on a 158-line run every row would be in flight at
                     the start, and a list that long is not a status, it is a
                     wall. The count in the header carries the rest. */
                  scanning.slice(0, 8).map((it) => (
                    <div key={it.id} className="k-inflight">
                      <div className="k-inflight-thumb">
                        <FeedThumb photoId={photoFor.get(it.id)} size={32} />
                      </div>
                      <span
                        style={{
                          flex: 1,
                          minWidth: 0,
                          fontSize: 12,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          color: 'var(--k-fg-3)',
                        }}
                      >
                        {it.description?.trim() || `Line ${fmtInt(it.line_no ?? it.id)}`}
                      </span>
                      <span className="k-mono" style={{ fontSize: 11, color: 'var(--k-fg-4)' }}>
                        pricing
                      </span>
                    </div>
                  ))
                )}
              </div>
            </section>

            {/* Terminal buckets, not sequential stages. These are outcomes a
                line can land in, and drawing them as a pipeline would imply an
                order that does not exist. */}
            <section className="k-proc-stats">
              <div className="k-proc-sec-hd">
                <span>Running totals</span>
              </div>
            <div style={{ padding: '4px 14px 12px' }}>
              {rows.map(([label, value, tone], i) => (
                <div
                  key={label}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    padding: '6px 0',
                    fontSize: 12.5,
                    borderBottom: i < rows.length - 1 ? '1px solid var(--k-line)' : 0,
                  }}
                >
                  <span style={{ color: 'var(--k-fg-3)' }}>{label}</span>
                  <span
                    className="k-mono"
                    style={{
                      fontWeight: 600,
                      fontVariantNumeric: 'tabular-nums',
                      // A zero is not an outcome worth colouring.
                      color:
                        value === 0
                          ? 'var(--k-fg-4)'
                          : tone === 'ok'
                            ? 'var(--k-ok)'
                            : tone === 'danger'
                              ? 'var(--k-danger)'
                              : 'var(--k-fg-2)',
                    }}
                  >
                    {fmtInt(value)}
                  </span>
                </div>
              ))}
            </div>
            </section>
          </div>
        </div>

          {stalled ? (
            <div className="k-share-snapnote" style={{ marginTop: 18 }}>
              <Icon d={I.info} size={13} />
              <span>
                This is taking longer than usual. The lines already priced are safe on the
                worksheet — you can open it and keep working while the rest finish.
              </span>
            </div>
          ) : null}

      </div>
    </div>
  )
}