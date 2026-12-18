import ItemHistory from './ItemHistory'
import ItemEvidence from './ItemEvidence'
import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import Badge from './Badge'
import { I, Icon } from './Icon'
import EditableCell from './EditableCell'
import { ApiError, api } from '../lib/api'
import { fmtCompPrice, fmtConfidence, fmtPct, fmtUSD } from '../lib/format'
import { citedCompIndex, isMerchantLink, sampleNote } from '../lib/comps-rules'
import { editDisplayLine, overrideItem, repriceItem } from '../lib/mutations'
import { useDepreciationRules } from '../lib/depreciation-rules'
import ClassOptionList from './ClassOptionList'
import { QUERY_MAX, composeQuery, isQueryValid, trimQuery } from '../lib/query'
import { CAPACITY_REASONS } from '../lib/types'
import { isPdfUrl } from '../lib/receipt-rules'
import ReceiptPdfTile from './ReceiptPdfTile'
import type {
  ClaimItemDetail,
  ClaimSummary,
  Comp,
  SelectCompResponse,
  ThumbnailsResponse,
} from '../lib/types'

/** Adjuster-facing copy for why a row is unpriced. */
const MANUAL_COPY: Record<string, string> = {
  manual_class: 'An appraisal class — never auto-priced.',
  luxury_brand: 'Names a luxury brand — routed for appraisal.',
  low_sample: 'Too few comparable listings to price confidently.',
  no_comps: 'No comparable listings found.',
  no_query: 'The photos told Kevin nothing it could search on. Describe the item and reprice.',
  no_description: 'No defensible description to price against.',
  // Kept DISTINCT from no_query on purpose: this line has a label, it just is
  // not one we will price from. "Tell us what it is" is the wrong ask when the
  // photos said nothing at all.
  vision_unavailable:
    'Kevin could not read these photos, and the label it does have is not one it will price from. Describe the item and reprice.',
  low_confidence_high_value: 'We found a price, but this line needs your eyes.',
  // Same shape as the line above and deliberately so: a price EXISTS, the
  // comps are on the row, and the only thing missing is a person agreeing with
  // it. Says the threshold, because "needs your eyes" without a reason reads
  // as the engine having failed -- it did not.
  watch_over_limit:
    'This watch priced above the $750 review limit, so Kevin held the figure for you. The listings it found are below; the withheld price is in the audit trail.',
  // Says WHAT went wrong in terms an adjuster can act on -- the listings are
  // of two different things -- without describing how Kevin picks among them,
  // which is internal (rule 10). "Too much spread" would mean nothing here.
  comps_disagree:
    'The listings Kevin found for this line disagree too widely to price from — they look like two different products. What it found is below, and the held figure is in the audit trail. Sharpen the description and re-price, or pick a listing yourself.',
  valuation_error: 'The comp lookup failed. A reprice will usually fix it.',
  // Paused-pricing reasons, one per cause (FRONTEND.md line 551-552). Each says
  // the line was deferred, not judged, and that Retry deferred prices it --
  // pricing resumes by itself, but a deferred line does not.
  // quota_exhausted is the hourly ceiling or a spent monthly plan, and ALSO a
  // provider outage on rows written between backend 3c766bd and 0fe58d9, so
  // its copy cannot promise "within the hour".
  quota_exhausted:
    'Pricing was paused — a search limit was reached, or the provider was briefly unavailable. Nothing is wrong with this item; use Retry deferred once pricing resumes.',
  budget_exhausted:
    'Pricing was paused for today’s capacity, which resets at midnight UTC. Nothing is wrong with this item; use Retry deferred after it resets.',
  vendor_unavailable:
    'Pricing was paused during a search provider outage. Nothing is wrong with this item; use Retry deferred once the outage clears.',
  placeholder_row: 'A template line — enter the price.',
  not_priced: 'Created deliberately unpriced.',
  enqueue_failed: 'The valuation job could not be queued. A reprice retries it.',
  // §5e. Flagged, never guessed: the line keeps what was read. Free, and not
  // a capacity wait -- Retry deferred never touches it.
  receipt_unreadable:
    'Receipt unreadable — check the receipt. Part of it was faded, cut off or uncertain, so Kevin left this for you rather than guessing.',
}

/**
 * Rule 11: a RESALE price must be visibly labelled wherever comps are shown,
 * so nobody reads a used-market figure as a new-replacement one. "Comparable
 * sale" alone did not say that -- it is the contract's field value, not a
 * sentence an adjuster reads as "used". This is the only place any basis is
 * shown, so it has to carry the whole disclosure.
 */
const BASIS_LABEL: Record<string, string> = {
  retail: 'Retail comp (new)',
  like_kind_new: 'Like-kind substitute (nearest new equivalent)',
  comparable_sale: 'Comparable sale (resale market, not a new-replacement price)',
  manual: 'Manual / appraisal',
  receipt: 'Purchase receipt',
}

export default function ItemDrawer({
  rowId,
  onClose,
  docked = false,
}: {
  rowId: number
  onClose: () => void
  docked?: boolean
}) {
  const [photoIndex, setPhotoIndex] = useState(0)
  const [editingQuery, setEditingQuery] = useState(false)
  const [draftQuery, setDraftQuery] = useState('')

  useEffect(() => {
    setPhotoIndex(0)
    setEditingQuery(false)
  }, [rowId])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  /** The live class schedule -- never a retyped list. */
  const rules = useDepreciationRules()

  const { data, error, isPending } = useQuery({
    queryKey: ['claim-item', rowId],
    queryFn: () => api.get<ClaimItemDetail>(`/v1/claim_items/${rowId}`),
    // image_url is signed for ~5 minutes, so this response genuinely goes stale.
    staleTime: 4 * 60 * 1000,
    // Reprice returns 202 and the engine works asynchronously: poll while the
    // row sits in `processing`, then stop. Never poll a terminal row.
    refetchInterval: (q) =>
      (q.state.data as ClaimItemDetail | undefined)?.status === 'processing' ? 2000 : false,
  })

  /**
   * The claim, only for its STATUS: holdback recovery is post-settlement and
   * stays hidden during the estimating pass. The id arrives on the item, so
   * this waits for it -- and it shares the worksheet's cache key, so in
   * practice it is a hit rather than a request.
   */
  const claim = useQuery({
    queryKey: ['claim', data?.claim_id],
    queryFn: () => api.get<ClaimSummary>(`/v1/claims/${encodeURIComponent(data!.claim_id)}`),
    enabled: !!data?.claim_id,
    staleTime: 60_000,
  })

  const photos = data?.photos ?? []
  const ids = photos.map((p) => p.photo_id)

  // photos[] carries no image_url by design -- thumbnails are a separate batch.
  const thumbs = useQuery({
    queryKey: ['thumbnails', ids],
    queryFn: () => api.get<ThumbnailsResponse>(`/v1/staging/photos/thumbnails?ids=${ids.join(',')}`),
    enabled: ids.length > 0,
    staleTime: 4 * 60 * 1000,
  })

  const thumbFor = (photoId: number) =>
    thumbs.data?.thumbnails.find((t) => t.id === photoId)?.image_url ?? null

  const current = photos[photoIndex]

  /**
   * Keep the selected tile on screen. A nine-photo set scrolls, and selecting
   * a photo from the evidence list at the bottom can land on a tile that is
   * out of view -- the big image would change with nothing in the strip
   * appearing to move. `nearest` so it never yanks a strip that is already
   * showing the tile.
   */
  const stripRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const tile = stripRef.current?.children[photoIndex]
    if (tile instanceof HTMLElement) {
      tile.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  }, [photoIndex])
  /*
   * ⛔ NOTHING FROM THE PREVIOUS ROW WHILE THIS ONE LOADS.
   *
   * The docked panel re-syncs in place as you click down the grid, so the
   * <img> keeps its DOM node and the browser keeps painting the old src until
   * a new one decodes. Clicking a blank line after a television showed the
   * television's photo and then dropped to "No photo" -- a line with no
   * evidence briefly appearing to have some, on a claim where the photo is
   * what substantiates the item.
   *
   * `isPending` is the whole guard: no image of any kind until THIS row's
   * detail has landed.
   */
  // photos[0] is always the same frame as image_url, so fall back to it.
  const imageSrc = isPending
    ? null
    : current
      ? (thumbFor(current.photo_id) ?? data?.image_url)
      : data?.image_url

  const queryClient = useQueryClient()
  const [notice, setNotice] = useState<string | null>(null)

  /** Remembered per browser; a blocked or cleared store just means "shown". */
  const [photoOpen, setPhotoOpen] = useState(() => {
    try {
      return localStorage.getItem('kevin.drawer.photo') !== 'hidden'
    } catch {
      return true
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem('kevin.drawer.photo', photoOpen ? 'shown' : 'hidden')
    } catch {
      /* private window, blocked storage -- the toggle still works this session */
    }
  }, [photoOpen])

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['claim-item', rowId] })
    void queryClient.invalidateQueries({ queryKey: ['claim-items'] })
    void queryClient.invalidateQueries({ queryKey: ['claim'] })
    // A Room/Area typed here can create a room server-side; keep "File in
    // room…" current (prefix match: every claim's room list).
    void queryClient.invalidateQueries({ queryKey: ['rooms'] })
  }

  /**
   * The panel is the PRIMARY editing surface for needs_manual rows, so every
   * identity field is editable here. Same routing as the grid: descriptive
   * fields through PATCH /v1/claim_items, money through …/override.
   */
  const editLine = useMutation({
    mutationFn: (body: Record<string, string | null>) => editDisplayLine(rowId, body),
    onSuccess: refresh,
  })

  /**
   * Take the price FROM a comp, and take its link with it.
   *
   * The engine picks one listing; when it picks the wrong one — a speaker
   * priced off a page of cleats — the adjuster could see the right listing
   * sitting in the panel and had no way to say "that one". Typing the number
   * in by hand worked, but left the line pointing at the listing it came from
   * being wrong about, or at nothing.
   *
   * Two calls because the API has two: the price is an override, the proof URL
   * is a display field.
   */
  /**
   * Pick a different comp (backend 2026-10-07, ask 23 — shipped).
   *
   * This replaces a stopgap that hand-priced the line through `override`. That
   * was wrong in three ways the route fixes: the override CLEARED the comps, so
   * the adjuster got one switch and then had nothing left to switch between;
   * the basis became `manual`, which is false on a line whose price is a real
   * listing's; and it was two calls racing. A selection keeps every comp, marks
   * the chosen one, leaves the line comp-priced and charges no quota.
   *
   * `price` is sent so a stale panel is refused with a 409 rather than quietly
   * selecting a comp the adjuster never saw.
   */
  const [linkNeeded, setLinkNeeded] = useState(false)
  const [linkDraft, setLinkDraft] = useState('')
  const selectComp = useMutation({
    mutationFn: (comp: { index: number; price: number }) =>
      api.post<SelectCompResponse>(`/v1/claim_items/${rowId}/select_comp`, {
        json: { index: comp.index, price: comp.price },
      }),
    onSuccess: (res) => {
      /* The chosen listing may have no store page. Say so and offer the one
         field that fixes it, rather than leaving the line silently unsourced:
         on a carrier-facing line that is the difference between substantiated
         and asserted. Every comp on a line priced before 2026-10-07 lands
         here; lines priced after it usually resolve. */
      setLinkNeeded(res.link_status === 'needed')
      setLinkDraft('')
      setNotice(null)
      refresh()
    },
    onError: (e) =>
      setNotice(
        e instanceof ApiError && e.status === 409
          ? 'That price has changed since the panel loaded. Reopen the line and pick again.'
          : /* 404/405 here is almost always the route not being deployed yet,
               not a missing line -- the panel is reading that same line fine.
               Saying "not found" would send someone hunting for a data problem
               that does not exist. */
            e instanceof ApiError && (e.status === 404 || e.status === 405)
            ? 'Choosing a comp is not available on the server yet. The line is unchanged — try again shortly.'
            : e instanceof Error
              ? e.message
            : 'Could not select that comp.',
      ),
  })

  const useComp = (comp: Comp, index: number) => {
    const price = Number(comp.price)
    if (!Number.isFinite(price) || price < 0) return
    selectComp.mutate({ index, price })
  }

  /**
   * A HAND-TYPED price clears the source link — but only when it is genuinely
   * a new number. The owner's rule, and it is the right one: if what you typed
   * happens to be a listing's price, that listing still substantiates it, and
   * silently dropping the link would cost the line its proof. If it matches
   * nothing on the page, the old link no longer describes the price and
   * keeping it would be a false citation.
   */
  const sourceForTypedPrice = (rcv: number): string | null => {
    const comps = data?.alternative_sources ?? []
    const i = citedCompIndex(rcv, comps)
    return i == null ? null : (comps[i]?.link ?? null)
  }
  const override = useMutation({
    mutationFn: (body: {
      quantity?: number
      rcv?: number
      age_years?: number
      category?: string
      // Sample-claim only -- see overrideItem. Ignored on a real claim.
    }) => overrideItem(rowId, body, data ?? undefined, claim.data?.tax_rate ?? null),
    onSuccess: refresh,
  })

  /**
   * One atomic call: the identity corrections ride WITH the query, because the
   * pipeline reads make_mfr and description to decide whether a line was priced
   * off other manufacturers' listings. A PATCH-then-reprice is a race, and
   * losing it is silent -- the line prices fine but its provenance is wrong.
   */
  const reprice = useMutation({
    mutationFn: (body: {
      query: string
      category?: string
      make_mfr?: string
      model_number?: string
      description?: string
    }) => repriceItem(rowId, body),
    onSuccess: () => {
      setEditingQuery(false)
      refresh()
    },
    onError: (e) => setNotice(e instanceof Error ? e.message : 'Reprice failed.'),
  })

  const repricing = data?.status === 'processing' || reprice.isPending

  const unpriced = data?.status === 'needs_manual'
  /** §5e: no search, no comp selection, no find-a-link on these lines. */
  const receiptLine = data?.valuation_basis === 'receipt'
  /**
   * Which listing the unit cost came from.
   *
   * An explicit `selected` flag WINS over the arithmetic: two comps can share a
   * price, so matching on "price equals rcv" cannot say which one the adjuster
   * picked. The flag is absent on every line nobody has chosen on, where the
   * arithmetic is still the only evidence there is.
   */
  const chosen = (data?.alternative_sources ?? []).findIndex((c) => c.selected)
  const cited =
    chosen >= 0 ? chosen : citedCompIndex(data?.rcv, data?.alternative_sources)
  /**
   * How many listings the price was chosen from -- an ENGINE claim, so it is
   * suppressed once the adjuster has chosen: on that line the price is their
   * pick, not a selection out of a bucket, and saying otherwise credits the
   * engine with a decision it did not make.
   */
  const sample =
    chosen >= 0
      ? null
      : sampleNote(data?.comp_sample_size, data?.alternative_sources?.length ?? 0)
  const waiting = Boolean(
    unpriced && data?.manual_reason && CAPACITY_REASONS.has(data.manual_reason),
  )

  return (
    <>
      {/* Docked, the panel is a column of the grid layout -- no scrim to dismiss. */}
      {docked ? null : <div className="k-drawer-scrim" onClick={onClose} />}
      <aside
        className={docked ? 'k-dock' : 'k-drawer'}
        role={docked ? 'complementary' : 'dialog'}
        aria-label="Item detail"
      >
        <div className="k-insp">
          <div className="k-insp-hd">
            {/*
              * THE LINE NUMBER, not the row id. A blank line fell back to
              * `Item 10549` -- a database key the adjuster has never seen,
              * sitting above a grid where the same row reads 0257. The id is
              * ours; the line number is theirs, and it is what the worksheet,
              * the export and the photo packet all cite.
              */}
            <strong>
              {data?.description ||
                (data?.line_no != null
                  ? `Line ${String(data.line_no).padStart(4, '0')}`
                  : 'Untitled line')}
            </strong>
            <button type="button" className="k-icon-btn" onClick={onClose} aria-label="Close">
              ✕
            </button>
          </div>

          {isPending ? <div className="k-insp-body">Loading…</div> : null}

          {error ? (
            <div className="k-insp-body">
              <p className="k-error">
                Could not load this item
                {error instanceof ApiError ? ` (HTTP ${error.status})` : ''}.
              </p>
            </div>
          ) : null}

          {data ? (
            <>
              {photoOpen ? (
                /* Keyed by the row so React replaces this subtree instead of
                   reusing the <img>, which is what let a decoded frame linger
                   across a row change. */
                <div className="k-insp-photo" key={rowId}>
                {/* A PDF receipt (§5e) has no thumbnail and its signed URL
                    serves application/pdf -- an <img> would render broken. */}
                {imageSrc && isPdfUrl(imageSrc) ? (
                  <ReceiptPdfTile
                    url={imageSrc}
                    style={{ height: 140, borderRadius: 6, border: '1px solid var(--k-line)' }}
                  />
                ) : imageSrc ? (
                  <img className="k-insp-img" src={imageSrc} alt={data.description ?? 'Item'} />
                ) : (
                  <div className="k-insp-img k-insp-img--empty">No photo</div>
                )}

                {/*
                  * A STRIP, not just arrows. Merging a wide shot with a model
                  * plate is the normal way to build one line, so "there is
                  * another photo" has to be visible rather than discoverable:
                  * a `1 / 2` between two chevrons is easy to read as a page
                  * counter for something else entirely, and people went
                  * looking in the evidence list at the bottom instead.
                  *
                  * The arrows stay for keyboard and for long sets, and the
                  * strip scrolls rather than shrinking the tiles -- a 9-photo
                  * set with 12px thumbnails would show nothing useful.
                  */}
                {photos.length > 1 ? (
                  <>
                    <div className="k-insp-photonav">
                      <button
                        type="button"
                        className="k-btn k-btn--ghost"
                        disabled={photoIndex === 0}
                        aria-label="Previous photo"
                        onClick={() => setPhotoIndex(photoIndex - 1)}
                      >
                        ‹
                      </button>
                      <span className="k-insp-hint">
                        {photoIndex + 1} / {photos.length}
                        {current?.is_primary ? ' · primary' : ''}
                        {current?.note ? ` · ${current.note}` : ''}
                      </span>
                      <button
                        type="button"
                        className="k-btn k-btn--ghost"
                        disabled={photoIndex >= photos.length - 1}
                        aria-label="Next photo"
                        onClick={() => setPhotoIndex(photoIndex + 1)}
                      >
                        ›
                      </button>
                    </div>

                    <div
                      ref={stripRef}
                      className="k-insp-strip"
                      role="tablist"
                      aria-label={`${photos.length} photos on this line`}
                      onKeyDown={(e) => {
                        if (e.key === 'ArrowLeft' && photoIndex > 0) {
                          e.preventDefault()
                          setPhotoIndex(photoIndex - 1)
                        }
                        if (e.key === 'ArrowRight' && photoIndex < photos.length - 1) {
                          e.preventDefault()
                          setPhotoIndex(photoIndex + 1)
                        }
                      }}
                    >
                      {photos.map((p, i) => {
                        const thumb = thumbFor(p.photo_id)
                        const on = i === photoIndex
                        return (
                          <button
                            key={p.photo_id}
                            type="button"
                            role="tab"
                            aria-selected={on}
                            tabIndex={on ? 0 : -1}
                            className={`k-insp-thumb${on ? ' k-insp-thumb--on' : ''}`}
                            title={p.note ?? (p.is_primary ? 'Primary photo' : `Photo ${i + 1}`)}
                            onClick={() => setPhotoIndex(i)}
                          >
                            {thumb && isPdfUrl(thumb) ? (
                              <ReceiptPdfTile url={thumb} link={false} compact />
                            ) : thumb ? (
                              <img src={thumb} alt="" loading="lazy" decoding="async" />
                            ) : (
                              /* The strip keeps its shape while URLs mint, so
                                 the row does not reflow under the cursor. */
                              <span className="k-insp-thumb-skel" aria-hidden="true" />
                            )}
                            {p.is_primary ? <span className="k-insp-thumb-pin" /> : null}
                          </button>
                        )
                      })}
                    </div>
                  </>
                ) : null}
                </div>
              ) : null}

              {/*
                * COLLAPSE THE PHOTO.
                *
                * The panel is a fixed-height column and the photo takes the
                * top half of it, so on a short window the fields, comps and
                * totals share a few hundred pixels and everything below the
                * carousel is read through a scrollbar. The photo is the thing
                * you look at once and the fields are the thing you work in.
                *
                * Remembered per browser, because someone who hides it is
                * working through a claim, not toggling it per line.
                */}
              <button
                type="button"
                onClick={() => setPhotoOpen((v) => !v)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  width: '100%',
                  padding: '8px 14px',
                  border: 0,
                  borderBottom: '1px solid var(--k-line)',
                  /* Readable, because this is a control and not a footnote.
                     It shipped at 11px in --k-fg-4 on --k-bg, which is the
                     tone for de-emphasised metadata -- on the one row telling
                     you how to get the rest of the panel back, it was
                     invisible. A control a user cannot find is not a control. */
                  background: 'var(--k-bg-2)',
                  color: 'var(--k-fg-2)',
                  fontSize: 12.5,
                  fontWeight: 500,
                  cursor: 'pointer',
                }}
              >
                <Icon d={photoOpen ? I.chevdown : I.chevright} size={12} stroke={2} />
                {photoOpen ? 'Hide photo' : `Show photo${photos.length > 1 ? ` (${photos.length})` : ''}`}
              </button>

              <div className="k-insp-body">
                {unpriced && data.manual_reason ? (
                  <div className={waiting ? 'k-lkq-note' : 'k-lkq-note k-lkq-note--warn'}>
                    <span className="k-lkq-note-l">
                      {waiting ? 'Pricing paused' : 'Needs your input'}
                    </span>
                    <span className="k-lkq-note-b">
                      {MANUAL_COPY[data.manual_reason] ?? 'This line needs a manual price.'}
                    </span>
                    {/* Post-promote and adjuster-facing, so the machine's read
                        of the photos belongs here -- it is the starting point
                        for the description this line needs, and the reason the
                        adjuster does not have to open the photo to guess. */}
                    {data.suggested_description &&
                    data.suggested_description !== data.description ? (
                      <span
                        className="k-lkq-note-b"
                        style={{ marginTop: 6, color: 'var(--k-fg-3)' }}
                      >
                        Kevin read this as:{' '}
                        <strong style={{ color: 'var(--k-fg-2)', fontWeight: 600 }}>
                          {data.suggested_description}
                        </strong>
                      </span>
                    ) : null}
                  </div>
                ) : null}

                <div className="k-insp-field">
                  <label>Description</label>
                  <EditableCell
                    variant="panel"
                    value={data.description ?? ''}
                    placeholder="Describe the item…"
                    onCommit={(next) => editLine.mutate({ description: next || null })}
                  />
                </div>

                <div className="k-insp-grid2">
                  <EditField
                    label="Room / Area"
                    value={data.room_area ?? ''}
                    placeholder="Room / area…"
                    onCommit={(next) => editLine.mutate({ room_area: next || null })}
                  />
                  <div className="k-insp-field">
                    <label>Content class</label>
                    <select
                      className="k-insp-input"
                      value={data.category ?? ''}
                      /* Age rides along so the engine re-runs on the new class;
                         category alone is not an engine trigger. */
                      onChange={(e) =>
                        override.mutate({
                          category: e.target.value,
                          age_years: data.age_years ?? 0,
                        })
                      }
                    >
                      {data.category ? null : <option value="">—</option>}
                      <ClassOptionList rules={rules.data} current={data.category} />
                    </select>
                  </div>
                  <EditField
                    label="Make / Mfr"
                    value={data.make_mfr ?? ''}
                    placeholder="Make…"
                    onCommit={(next) => editLine.mutate({ make_mfr: next || null })}
                  />
                  <EditField
                    label="Model #"
                    value={data.model_number ?? ''}
                    placeholder="Model #"
                    mono
                    onCommit={(next) => editLine.mutate({ model_number: next || null })}
                  />
                  <EditField
                    label="Quantity"
                    value={String(data.quantity)}
                    placeholder="1"
                    numeric
                    onCommit={(next) => {
                      const quantity = parseInt(next, 10)
                      if (Number.isFinite(quantity) && quantity >= 1) override.mutate({ quantity })
                    }}
                  />
                  <EditField
                    label="Unit cost"
                    value={data.rcv === null ? '' : String(data.rcv)}
                    placeholder="Enter a price…"
                    numeric
                    money
                    onCommit={(next) => {
                      const rcv = Number(next)
                      if (!Number.isFinite(rcv) || rcv < 0) return
                      override.mutate({ rcv })
                      // Keep the link when the number IS one of the listings;
                      // drop it when the price came from nowhere on this page.
                      const url = sourceForTypedPrice(rcv)
                      if (url !== (data.manual_source_url ?? null)) {
                        editLine.mutate({ manual_source_url: url })
                      }
                    }}
                  />
                </div>

                <div className="k-insp-field">
                  <label>Age (yrs)</label>
                  <EditableCell
                    variant="panel"
                    value={data.age_years === null || data.age_years === 0 ? '' : String(data.age_years)}
                    placeholder={unpriced ? '' : 'Years'}
                    numeric
                    disabled={unpriced}
                    title={unpriced ? 'Unpriced — set a price before entering age' : undefined}
                    onCommit={(next) => {
                      const age = Number(next)
                      if (Number.isFinite(age) && age >= 0) override.mutate({ age_years: age })
                    }}
                  />
                </div>

                {/* Owner, 2026-11-21: receipts are never re-priced. A receipt
                    line was never searched, so there is no query to show and
                    nothing here may run one -- the receipt price is the price.
                    Price, qty, description and age stay hand-editable above. */}
                {receiptLine ? null : (
                <div className="k-insp-field">
                  <label>Search query</label>

                  {editingQuery ? (
                    <>
                      <input
                        className="k-insp-input"
                        value={draftQuery}
                        autoFocus
                        disabled={repricing}
                        maxLength={QUERY_MAX}
                        onChange={(e) => setDraftQuery(e.target.value)}
                      />
                      <span className="k-insp-hint">
                        Kevin re-searches live comps from this exact text — nothing inferred.{' '}
                        {draftQuery.trim().length}/{QUERY_MAX}
                      </span>
                      <div className="k-insp-actions">
                        <button
                          type="button"
                          className="k-btn k-btn--ghost k-btn--sm"
                          disabled={repricing}
                          onClick={() => setEditingQuery(false)}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="k-btn k-btn--sm"
                          disabled={repricing || !isQueryValid(draftQuery)}
                          onClick={() =>
                            reprice.mutate({
                              query: trimQuery(draftQuery),
                              make_mfr: data.make_mfr ?? undefined,
                              model_number: data.model_number ?? undefined,
                              description: data.description ?? undefined,
                              category: data.category ?? undefined,
                            })
                          }
                        >
                          {repricing ? 'Re-pricing…' : 'Re-price'}
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="k-insp-static">{data.query || '—'}</div>
                      {/*
                        * SAY WHAT THIS STRING IS. It is often a part number
                        * read off a box -- "BSD.SP.MR.NEO.4.CC.4O" -- which
                        * means nothing to the person reading it, and when the
                        * comps come back wrong that string is the reason.
                        * Without this line the field looks like a diagnostic
                        * to ignore rather than the one input that re-prices
                        * the line.
                        */}
                      {/*
                        * A LINE THAT WAS NEVER SEARCHED HAS NO "text Kevin
                        * searched", and this field is about to see a lot of
                        * them: a row imported with a price from the file is
                        * basis `manual` with a null query, and the owner's
                        * rule (2026-12-03) is that clearing a bad price and
                        * letting the engine run happens right here —
                        * "Edit & re-price" seeds a query from the description
                        * and searches. Telling that adjuster this is what we
                        * searched would be a plain lie about their own line.
                        */}
                      <span className="k-insp-hint">
                        {data.query
                          ? 'The exact text Kevin searched for these comps. If the comps below are for the wrong thing, this is usually why — edit it and re-price.'
                          : 'This line was never searched — its price came from you or from an imported list. Edit & re-price hands it to Kevin to price from comps.'}
                      </span>
                      <span className="k-insp-hint">
                        {data.confidence !== null
                          ? `Confidence ${fmtConfidence(data.confidence)}`
                          : 'No confidence recorded'}
                        {data.is_manually_queried ? ' · manually refined' : ''}
                      </span>
                      <div className="k-insp-actions">
                        <button
                          type="button"
                          className="k-btn k-btn--ghost k-btn--sm"
                          disabled={repricing}
                          onClick={() => {
                            // Seed from the identity fields, trimmed at a word
                            // boundary, and show the adjuster the exact text
                            // that will be searched.
                            setDraftQuery(
                              data.query?.trim() ||
                                composeQuery({
                                  make_mfr: data.make_mfr,
                                  model_number: data.model_number,
                                  description: data.description,
                                }),
                            )
                            setEditingQuery(true)
                          }}
                        >
                          Edit &amp; re-price
                        </button>
                      </div>
                    </>
                  )}
                </div>
                )}

                {repricing ? (
                  <div className="k-reprice-status">
                    <span className="k-spinner" />
                    Re-running the pricing engine — price and comps update when it lands.
                  </div>
                ) : null}

                {notice ? <p className="k-error">{notice}</p> : null}

                {/* Internal pricing provenance. Quiet, never a warning, never exported. */}
                {data.substitution_note ? (
                  <div className="k-lkq-note">
                    <span className="k-lkq-note-l">Like-kind substitution</span>
                    <span className="k-lkq-note-b">{data.substitution_note}</span>
                  </div>
                ) : null}

                {/* A receipt line (§5e) was never searched: the receipt IS
                    the source, so there is no comp list and no find-a-link
                    fallback to offer. */}
                {receiptLine ? (
                  <div className="k-insp-field">
                    <label>Source</label>
                    <span style={{ fontSize: 12.5, color: 'var(--k-fg-2)' }}>Source: purchase receipt</span>
                    <span className="k-insp-hint">
                      The price is the regular price printed on the receipt — no search, no comparable listings.
                    </span>
                  </div>
                ) : (
                <div className={`k-insp-field${repricing ? ' k-cell--pending' : ''}`}>
                  <label>Comparable listings</label>
                  {data.alternative_sources?.length ? (
                    <>
                      <div className="k-insp-alts">
                        {data.alternative_sources.map((comp, index) => (
                          <CompRow
                            key={index}
                            comp={comp}
                            preferred={index === 0}
                            cited={index === cited}
                            busy={
                              repricing ||
                              override.isPending ||
                              editLine.isPending ||
                              selectComp.isPending
                            }
                            onUse={index === cited ? undefined : () => useComp(comp, index)}
                          />
                        ))}
                      </div>
                      {/* NAMES THE LISTING, does not restate the method. The
                          engine picks the middle price among ALL the comps it
                          found, and this panel shows only a few of them -- on
                          the sample's Hot Wheels line the unit cost is $11.00
                          beside displayed comps of $11.00, $8.99 and $7.99, so
                          "the middle one" would read as wrong against what is
                          on screen. The badge does that work instead.

                          Only when the arithmetic proves it. Since 2026-09-29
                          the engine prices at an actual listing -- the middle
                          one by price -- but lines priced before that keep a
                          median that matches no comp, and nothing in the
                          payload says which rule ran. A comp whose price IS
                          the unit cost is a fact about THIS line; the rule in
                          general is a claim we cannot make from here.
                          Suppressed on a hand-entered price, which has no
                          comps and carries the adjuster's own link. */}
                      {cited !== null && data.valuation_basis !== 'manual' ? (
                        <span className="k-insp-hint">
                          {chosen >= 0
                            ? 'Unit cost is the price of the listing you chose.'
                            : `Unit cost is the price of a single listing — the one marked above — and the Source Link points at it${sample ? `, ${sample}` : ''}.`}
                        </span>
                      ) : null}

                      {/* The chosen listing has no store page, so the line has
                          no Source Link until one is pasted. Offered here,
                          beside the comp it belongs to, rather than left for
                          the adjuster to discover a field away. */}
                      {linkNeeded ? (
                        <div className="k-lkq-note" style={{ marginTop: 8 }}>
                          <span className="k-lkq-note-l">Source link needed</span>
                          <span className="k-lkq-note-b">
                            That listing has no store page Kevin can link to. Paste one to
                            substantiate the line.
                          </span>
                          <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                            <input
                              className="k-input"
                              style={{ flex: 1, minWidth: 0 }}
                              placeholder="https://…"
                              value={linkDraft}
                              onChange={(e) => setLinkDraft(e.target.value)}
                            />
                            <button
                              type="button"
                              className="k-btn k-btn--sm"
                              disabled={!isMerchantLink(linkDraft) || editLine.isPending}
                              title={
                                isMerchantLink(linkDraft)
                                  ? 'Save as this line’s Source Link'
                                  : 'Needs a full http(s) link to the listing'
                              }
                              onClick={() => {
                                editLine.mutate({ manual_source_url: linkDraft.trim() })
                                setLinkNeeded(false)
                              }}
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              className="k-btn k-btn--sm k-btn--ghost"
                              onClick={() => setLinkNeeded(false)}
                            >
                              Later
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </>
                  ) : (
                    <span className="k-insp-hint">
                      No comps on this line{unpriced ? ' — it is unpriced.' : '.'}
                    </span>
                  )}
                </div>
                )}

                {/* Every figure below is the server's, read verbatim. */}
                <div className={`k-insp-totals${repricing ? ' k-cell--pending' : ''}`}>
                  <div>
                    <span>Unit cost (pre-tax)</span>
                    <span className="k-mono">{fmtUSD(data.rcv)}</span>
                  </div>
                  <div>
                    <span>Extended cost</span>
                    <span className="k-mono">{fmtUSD(data.ext_cost)}</span>
                  </div>
                  <div>
                    <span>Sales tax</span>
                    <span className="k-mono">{fmtUSD(data.tax)}</span>
                  </div>
                  <div>
                    <span>RCV + Tax</span>
                    <span className="k-mono">{fmtUSD(data.rcv_total_incl)}</span>
                  </div>
                  <div>
                    <span>
                      Depreciation
                      {data.depreciation_pct !== null ? ` · ${fmtPct(data.depreciation_pct)}` : ''}
                    </span>
                    {/* Depreciation is always >= 0, so never print a signed zero. */}
                    <span className="k-mono">
                      {data.depreciation_amount && data.depreciation_amount > 0
                        ? `−${fmtUSD(data.depreciation_amount)}`
                        : fmtUSD(data.depreciation_amount)}
                    </span>
                  </div>
                  <div className="k-insp-totals-acv">
                    <span>ACV</span>
                    <span className="k-mono">{fmtUSD(data.acv_total_incl)}</span>
                  </div>
                </div>

                <span className="k-insp-hint">
                  {[
                    data.valuation_basis ? `Basis: ${BASIS_LABEL[data.valuation_basis]}` : null,
                    /*
                     * WHERE A MANUAL PRICE CAME FROM.
                     *
                     * `override_reason` has been on the detail payload all
                     * along and was rendered nowhere -- so a line imported
                     * from a priced list ("Price from imported list") was
                     * indistinguishable from one an adjuster typed, on a
                     * figure nobody can otherwise account for. Owner asked
                     * where the source was on eight custom-furniture lines
                     * worth 2,300; the answer existed and was invisible.
                     *
                     * Detail only: the LIST payload omits this field, which
                     * is why the worksheet Source column still shows "+ add"
                     * rather than naming the file (BACKEND-PROMPTS 41).
                     */
                    data.override_reason ? `Price source: ${data.override_reason}` : null,
                    data.depreciation_method
                      ? `Method: ${data.depreciation_method.replace('_', ' ')}`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>

                {/* The audit trail. Lazy: nothing is fetched until asked, and
                    most rows are never asked about. */}
                <ItemEvidence
                  item={data}
                  claimStatus={claim.data?.status}
                  onShowPhoto={(photoId) => {
                    const i = photos.findIndex((p) => p.photo_id === photoId)
                    if (i >= 0) setPhotoIndex(i)
                  }}
                />
                <ItemHistory rowId={rowId} />
              </div>
            </>
          ) : null}
        </div>
      </aside>
    </>
  )
}

function EditField({
  label,
  value,
  mono,
  numeric,
  money,
  placeholder,
  onCommit,
}: {
  label: string
  value: string
  mono?: boolean
  numeric?: boolean
  money?: boolean
  placeholder?: string
  onCommit: (next: string) => void
}) {
  return (
    <div className="k-insp-field">
      <label>{label}</label>
      <EditableCell
        variant="panel"
        value={value}
        mono={mono}
        numeric={numeric}
        money={money}
        placeholder={placeholder}
        onCommit={onCommit}
      />
    </div>
  )
}

/**
 * Only comp[0] carries a resolved merchant link. Runners-up hold a Google
 * Shopping SEARCH url, so they render as plain text -- a carrier clicking
 * through to a results page reads as sloppy substantiation.
 *
 * Always show `title`: a like-kind comp is often a different brand, which is
 * correct methodology but misleading if we print only merchant + price.
 */
function CompRow({
  comp,
  preferred,
  cited,
  busy,
  onUse,
}: {
  comp: Comp
  /**
   * alternative_sources[0] is the PREFERRED SOURCE for the item's content
   * class. That is ALL it is -- array order is source preference and nothing
   * else.
   *
   * It used to also mean "the one comp with a real merchant link", and this
   * component linked index 0 because of it. That stopped being true on
   * 2026-09-24, when the backend moved the one resolution it pays for to the
   * comp nearest the RCV: display order deliberately did not change, so
   * nothing on screen showed that the link had moved. Linkability is now
   * decided by `isMerchantLink` reading the URL itself.
   *
   * Index 0 is also NOT necessarily the comp the price came from -- `cited`
   * marks that one, when the arithmetic proves it.
   */
  preferred: boolean
  /** This comp's price IS the unit cost, so it is the listing being cited. */
  cited?: boolean
  busy?: boolean
  /** Absent on the cited comp -- it is already the price. */
  onUse?: () => void
}) {
  const body = (
    <>
      <span className="k-comp-title">{comp.title || 'Untitled listing'}</span>
      <span className="k-comp-src">{comp.source || '—'}</span>
      <span className="k-comp-price k-mono">{fmtCompPrice(comp.price)}</span>
      {/* One badge, and the cited listing wins it: "this is where the number
          came from" is what an adjuster is looking for, and it outranks which
          source the class prefers. */}
      {cited ? (
        <Badge tone="ok">This is the unit cost</Badge>
      ) : preferred ? (
        <Badge tone="accent">Preferred source</Badge>
      ) : null}
    </>
  )

  /*
   * The row stays a LINK where it was one -- opening the listing is still the
   * first thing anyone does with a comp -- and "Use this price" sits beside it
   * rather than swallowing the row, so neither action is hidden behind the
   * other. Priceless comps get no button: there is nothing to take.
   */
  const use =
    onUse && Number.isFinite(Number(comp.price)) ? (
      <button
        type="button"
        className="k-btn k-btn--sm k-btn--ghost k-comp-use"
        disabled={busy}
        title="Price this line from this listing, and cite it as the source"
        onClick={(e) => {
          e.preventDefault()
          e.stopPropagation()
          onUse()
        }}
      >
        Use this price
      </button>
    ) : null

  /* The comp that HOLDS a merchant URL gets the anchor, whichever it is.
     Keyed off the value rather than the position, so it stays right across
     both link rules and on lines priced under either. */
  if (isMerchantLink(comp.link)) {
    return (
      <div className="k-insp-alt-row">
        <a className="k-insp-alt" href={comp.link} target="_blank" rel="noreferrer noopener">
          {body}
        </a>
        {use}
      </div>
    )
  }
  return (
    <div className="k-insp-alt-row">
      <div className="k-insp-alt k-insp-alt--flat">{body}</div>
      {use}
    </div>
  )
}
