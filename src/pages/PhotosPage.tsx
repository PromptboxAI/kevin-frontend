import { fetchAllClaimItems } from '../lib/claim-items-all'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useParams } from 'react-router-dom'
import PendingStagingAlert from '../components/PendingStagingAlert'
import AppHeader from '../components/AppHeader'
import Badge from '../components/Badge'
import ClaimMissing from '../components/ClaimMissing'
import ClaimTabs from '../components/ClaimTabs'
import { I, Icon } from '../components/Icon'
import ReceiptPdfTile from '../components/ReceiptPdfTile'
import { isPdfUrl } from '../lib/receipt-rules'
import { ApiError, api, retryUnlessMissing } from '../lib/api'
import { BULK_ATTEMPTS, runBulkWaves } from '../lib/bulk-waves'
import { attachItemPhotos, detachItemPhotos } from '../lib/evidence'
import { createBlankRow, createBlankRows } from '../lib/mutations'
import { deleteStagingPhoto, getStaging, reclassifyGroup } from '../lib/staging'
import { deleteConflictCopy } from '../lib/staging-copy'
import { fmtConfidence, fmtInt, fmtUSD } from '../lib/format'
import { fetchAllClaimPhotos } from '../lib/photos'
import {
  ATTACH_CONCURRENCY,
  chunkPhotos,
  groupsToExclude,
  mapLimit,
  needsConfirm,
  pairRows,
  promotablePhotos,
  promoteCostNote,
  promoteSummary,
} from '../lib/photo-promote'
import { numberRows } from '../lib/rows'
import {
  bucketOf,
  framesPerItem,
  indexItems,
  itemForPhoto,
  roomBuckets,
  stateFacets,
} from '../lib/photo-rules'
import type { ClaimPhoto, PhotoBucket } from '../lib/photo-rules'
import { useThumb } from '../lib/thumbnails'
import type {
  ClaimItem,
  ClaimItemDetail,
  ClaimSummary,
} from '../lib/types'

/**
 * Screen 16 -- every photo on the claim, and what each one produced.
 *
 * Ported from `design/components/claim-photos.jsx`. The layout, class names and
 * three-pane anatomy are lifted verbatim; what changed is the DATA, because the
 * prototype's photo objects carried fields this API does not have. Each
 * deviation is marked where it occurs, per the porting rule.
 *
 * ── STATE MAP ────────────────────────────────────────────────────────────
 * Audited 2026-10-07 after four bugs that were all one bug. Read this before
 * adding anything that writes to `focused` or depends on a line number.
 *
 * SERVER, three independent queries:
 *   claim      — the claim header.
 *   data       — the photos.            } these two are JOINED, and the second
 *   itemsPage  — every line item.       } lands later than the first.
 *
 * Everything an adjuster reads comes off that join: the tile's "Line 0045",
 * the grid's ORDER, the frame numbers, and which photo the panel opens on.
 * `joined` gates the grid on both, because a half-joined render is a render of
 * something not true yet — it is what produced the flash of internal photo ids,
 * the reshuffle behind it, and the panel opening on the wrong line.
 *
 * LOCAL:
 *   state / room / q  — filters. Narrowing resets `shown` DURING render, so the
 *                       new result set never paints inside the old window.
 *   shown             — lazy window, extended by the sentinel observer.
 *   focused           — the panel. FIVE writers: the auto-open effect, a tile
 *                       click, the panel's own strip, the lightbox pager, and
 *                       the follow-the-filter effect; plus the close button,
 *                       which sets it null. TWO of those must not fight the
 *                       close button, and both guard the same way — by
 *                       returning early rather than re-selecting. The auto-open
 *                       runs ONCE (`autoOpened`); when it ran on every render
 *                       the close button could not work, because the next
 *                       render immediately re-selected photo[0]. The filter
 *                       effect returns when `focused` is already null, or it
 *                       would re-open on the first visible photo the instant
 *                       the panel was closed.
 *   full              — the lightbox. Only rendered with a `focus`, so closing
 *                       the panel cannot leave it orphaned.
 *
 * The rule the four bugs came from: before adding a control that writes
 * `focused`, or a label that reads a line number, check what else already
 * does — on this screen it is rarely nothing.
 */

const PAGE = 36

export default function PhotosPage() {
  const { claimId = '' } = useParams()
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const { data: claim, error: claimError } = useQuery({
    queryKey: ['claim', claimId],
    queryFn: () => api.get<ClaimSummary>(`/v1/claims/${encodeURIComponent(claimId)}`),
    enabled: !!claimId,
    retry: retryUnlessMissing,
  })

    /*
     * PAGED. `getClaimPhotos` stops at the contract's 500 and the gallery used
     * the answer as the whole claim -- so on a 1,659-photo claim the tab
     * showed the first 500 and the WHERE IT SITS facets counted only those:
     * "Backs a line item 449" and "In staging 51" beside a tab badge reading
     * 1,659 and a worksheet of 1,408 lines. The two facets summed to exactly
     * 500, which is the tell. An adjuster reading 51 photos in staging and
     * deciding what to do about them was reading a number that meant "51 of
     * the first 500".
     *
     * This is the same cap, in the same shape, that `fetchAllClaimPhotos` was
     * written for after the processing screen hit it. It was never brought
     * here.
     */
  const { data, isLoading, error } = useQuery({
    queryKey: ['claim-photos', claimId],
    queryFn: () => fetchAllClaimPhotos(claimId),
    enabled: !!claimId,
  })

  /**
   * The items, purely to caption the photos.
   *
   * The photo payload carries an `item_id` and nothing else about the line --
   * no description, no price, no class. Joining here is what turns "photo 3886"
   * into "Sonos Arc soundbar · $402.61". One page-sized fetch, reusing the
   * worksheet's own cache key so moving between the two costs nothing.
   */
  const { data: itemsPage, isPending: itemsPending } = useQuery({
    queryKey: ['claim-items-flat', claimId],
    /* Paged, because `limit` is capped at 100 server-side -- see
       fetchAllClaimItems for what that silently broke here. */
    queryFn: () => fetchAllClaimItems(claimId),
    enabled: !!claimId,
  })

  /**
   * ⏳ ONE READINESS GATE, and the reason it exists.
   *
   * This screen reads TWO independent queries: the photos, and the claim's
   * line items. Almost everything an adjuster sees is joined from both — the
   * tile's "Line 0045", the grid's order, the frame numbers, which photo the
   * panel opens on. The items query is the slower of the two and resolves
   * after the photos do.
   *
   * Rendering in between produced four separate symptoms, all reported as
   * separate bugs and all the same thing:
   *
   *   1. tiles captioned "Photo 6237", then switching to "Line 0001";
   *   2. the grid in internal photo-id order, then reshuffling into line order;
   *   3. the panel auto-opening on whatever had the lowest photo id (line 0091
   *      on the owner's claim) because it fired during that window;
   *   4. frame numbers assigned off the pre-sort order, then renumbering.
   *
   * Each was patched where it showed. This is the cause: a half-joined render
   * is a render of something that is not true yet. The page now waits for both
   * and paints once.
   *
   * `isPending`, not `data === undefined`: if the items query FAILS the gate
   * must open anyway, and it degrades honestly — no line numbers, tiles fall
   * back to the photo id, and they stay that way rather than flickering.
   */
  const joined = !isLoading && !itemsPending

  const photosRaw = useMemo(() => data?.photos ?? [], [data])
  const items = useMemo(() => itemsPage?.items ?? [], [itemsPage])
  const byId = useMemo(() => indexItems(items), [items])
  /**
   * The worksheet's own line numbers (numberRows), so an unidentified item is
   * "Line 40" here exactly when it is #40 there. Only when every item came
   * back: numbering a partial page would give the wrong numbers.
   */
  /**
   * IN WORKSHEET ORDER. The API returns photos in its own order, which matched
   * neither the worksheet nor the export, so the same claim read three
   * different ways depending on which screen you were on and an adjuster could
   * not check one against another.
   *
   * Sorted by the line each photo backs, then by photo id so the frames of one
   * merged item stay in the order they were shot. Photos backing no line --
   * still in staging, or excluded -- collect at the end rather than
   * interleaving: they have no place in a numbered walk-through, and burying
   * them mid-grid is how they get missed.
   *
   * Declared AFTER lineNos below in source order would be a use-before-define,
   * so it reads the map lazily inside the memo.
   */
  const lineNos = useMemo(
    () =>
      (itemsPage?.count ?? 0) <= items.length
        ? new Map(numberRows(items).map((r) => [r.id, r.lineNo]))
        : new Map<number, number>(),
    [items, itemsPage?.count],
  )

  const photos = useMemo(() => {
    const key = (p: ClaimPhoto): number =>
      p.item_id == null ? Number.POSITIVE_INFINITY : (lineNos.get(p.item_id) ?? Number.POSITIVE_INFINITY)
    return [...photosRaw].sort((a, b) => {
      const ka = key(a)
      const kb = key(b)
      if (ka !== kb) return ka - kb
      return a.photo_id - b.photo_id
    })
  }, [photosRaw, lineNos])

  const frames = useMemo(() => framesPerItem(photos), [photos])
  /**
   * Which frame each photo is, within its line.
   *
   * This tab is a gallery of PHOTOS, so a line merged from two shots gets two
   * tiles -- correct, and the counts depend on it, but two tiles both reading
   * "Line 0003" look like the same thing listed twice. Numbering them says
   * they are two frames of one line, which is what they are. Built off the
   * already-sorted list, so frame 1 is the earliest shot.
   */
  const frameNos = useMemo(() => {
    const seen = new Map<number, number>()
    const out = new Map<number, number>()
    for (const p of photos) {
      if (p.item_id == null) continue
      const n = (seen.get(p.item_id) ?? 0) + 1
      seen.set(p.item_id, n)
      out.set(p.photo_id, n)
    }
    return out
  }, [photos])

  const facets = useMemo(() => stateFacets(photos), [photos])
  const rooms = useMemo(() => roomBuckets(photos), [photos])

  const [state, setState] = useState<PhotoBucket | null>(null)
  const [room, setRoom] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [focused, setFocused] = useState<number | null>(null)
  const [full, setFull] = useState(false)
  const [shown, setShown] = useState(PAGE)

  /**
   * Reset the window when the filter changes.
   *
   * Adjusted during render rather than in an effect: an effect would paint the
   * new result set with the OLD window first, so narrowing a filter briefly
   * shows more tiles than match it.
   */
  /**
   * The bulk selection, and why it is CLEARED when the filter moves.
   *
   * Keeping it would be friendlier right up until it was not: select all 51
   * in staging, switch the facet to "Backs a line item", press the button,
   * and 51 rows appear for photos that are no longer on screen. An action
   * whose target you cannot see is the one kind of bulk action that must not
   * exist. Selection is therefore always a subset of what is visible, and
   * "Select all" means exactly what the grid is showing.
   */
  const [picked, setPicked] = useState<ReadonlySet<number>>(() => new Set())

  /*
   * Past 50 the button asks before it fires, and this is the arming flag.
   *
   * Disarmed the moment the selection moves -- adjusted during render, like
   * the window reset above, so an armed button can never be left pointing at
   * a set the adjuster has since changed. Arming itself does not touch
   * `picked`, so it survives its own click.
   */
  const [armBulk, setArmBulk] = useState(false)
  const [prevPicked, setPrevPicked] = useState(picked)
  if (prevPicked !== picked) {
    setPrevPicked(picked)
    if (armBulk) setArmBulk(false)
  }

  const filterKey = `${state ?? ''}|${room ?? ''}|${q}`
  const [prevFilter, setPrevFilter] = useState(filterKey)
  if (prevFilter !== filterKey) {
    setPrevFilter(filterKey)
    setShown(PAGE)
    if (picked.size > 0) setPicked(new Set())
  }

  /**
   * Something is always in the detail panel.
   *
   * Its 360px column is reserved by the grid whether or not it has content, so
   * an unfocused gallery renders a quarter of the screen as blank paper. The
   * design opens on a focused photo for the same reason.
   *
   * ⚠️ ONCE, AND NEVER AFTER A CLOSE. This used to re-select photo[0] on every
   * render where nothing was focused, which meant the panel's own close button
   * could not work: setFocused(null) was undone by the next render before
   * anything was painted, and the X looked broken. It opens the first photo on
   * arrival; after that, what is focused is the adjuster's business.
   */
  const autoOpened = useRef(false)
  useEffect(() => {
    if (autoOpened.current || photos.length === 0) return
    /*
     * WAIT FOR THE ORDER TO MEAN SOMETHING.
     *
     * `photos` sorts by the line each one backs, but the line numbers come
     * from a SEPARATE query that resolves after this one. Fire before it lands
     * and every sort key is Infinity, the array falls back to internal photo-id
     * order, and the panel opens on whatever has the lowest id -- line 0091 on
     * the owner's claim, which is precisely the ordering the sort exists to
     * replace. By the time the items query has settled, photos[0] is line 0001.
     *
     * `itemsPage` rather than a non-empty lineNos: a claim can legitimately
     * have photos and no line items, and waiting for numbers that will never
     * arrive would leave the panel shut forever.
     */
    if (!joined) return
    autoOpened.current = true
    setFocused(photos[0].photo_id)
  }, [photos, joined])

  /**
   * MAKE LINE ITEMS FROM EVERY SELECTED PHOTO.
   *
   * The same three steps as the detail panel's single-photo promote, in the
   * same order and for the same reasons (see that mutation for the long
   * version): exclude the live staging sets FIRST so nothing can be promoted
   * twice, then create the rows, then attach each photo to its row.
   *
   * What bulk adds:
   *
   *   - ONE insert per 500 rows rather than one per row. 300 rows created
   *     one at a time is 300 round trips, about a minute, with nothing on
   *     screen but a spinner.
   *   - A short `item_ids` answer STOPS the run. Pairing is positional, so a
   *     missing row would slide every later photo onto the wrong line, and a
   *     quietly mis-paired worksheet is worse than a refusal.
   *   - A failed attach is counted, not thrown. The row exists and is blank;
   *     saying so is the honest end state, and the photo is untouched on the
   *     claim either way (rule 22 -- nothing here destroys evidence).
   *
   * It does NOT navigate afterwards. The single-photo version jumps to the
   * row because there is exactly one and typing its description is the next
   * thing to do; jumping to one of 300 would be an arbitrary choice.
   */
  const [promoting, setPromoting] = useState<{ done: number; total: number } | null>(null)
  const [promoteNote, setPromoteNote] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<{ done: number; total: number } | null>(null)
  const [armDeleteMany, setArmDeleteMany] = useState(false)

  /**
   * Delete the selected photos outright.
   *
   * WHY IT EXISTS (owner, 2026-12-11): "if I select all images that didn't
   * price, why can't I delete them to clean up my photos section?" He could
   * not because nothing was wired -- the bar offered Clear and Make N line
   * items and no third verb -- while the detail panel has always deleted ONE
   * staged photo at a time. At 427 photos that is not an answer.
   *
   * Through `runBulkWaves`, so it inherits what the staging bulk actions had
   * to learn the hard way: six in flight, `404` counts as done, transient
   * statuses retry, a real refusal stops the run and says why, and the counts
   * are reported rather than implied.
   */
  const deleteMany = useMutation({
    mutationFn: async (chosenPhotos: ClaimPhoto[]) => {
      setPromoteNote(null)
      setDeleting({ done: 0, total: chosenPhotos.length })
      const stuck = await runBulkWaves(
        chosenPhotos,
        (p) => deleteStagingPhoto(claimId, p.photo_id),
        (done) => setDeleting({ done, total: chosenPhotos.length }),
      )
      return { asked: chosenPhotos.length, stuck }
    },
    onSuccess: ({ asked, stuck }) => {
      setPicked(new Set())
      setArmDeleteMany(false)
      setDeleting(null)
      setPromoteNote(
        stuck > 0
          ? `Deleted ${fmtInt(asked - stuck)} of ${fmtInt(asked)} photos. ${fmtInt(stuck)} would not delete after ${BULK_ATTEMPTS} tries — select those and try again.`
          : `Deleted ${fmtInt(asked)} photo${asked === 1 ? '' : 's'}.`,
      )
      void queryClient.invalidateQueries({ queryKey: ['claim-photos', claimId] })
      void queryClient.invalidateQueries({ queryKey: ['staging', claimId] })
      void queryClient.invalidateQueries({ queryKey: ['claim', claimId] })
    },
    onError: (e: unknown) => {
      setArmDeleteMany(false)
      setDeleting(null)
      setPromoteNote(
        e instanceof ApiError && e.status === 409
          ? deleteConflictCopy(e.detail)
          : 'Could not delete those photos. Some may already be gone — reload to see what is left.',
      )
      /* Unconditional: a half-finished delete over a stale grid is what had
         the owner pressing the button again on staging. */
      void queryClient.invalidateQueries({ queryKey: ['claim-photos', claimId] })
      void queryClient.invalidateQueries({ queryKey: ['staging', claimId] })
    },
  })

  const promoteMany = useMutation({
    mutationFn: async (chosen: ClaimPhoto[]) => {
      setPromoteNote(null)
      setPromoting({ done: 0, total: chosen.length })
      const ids = new Set(chosen.map((p) => p.photo_id))

      // 1. Live sets first, and only if any selected photo could be in one.
      if (chosen.some((p) => p.session_id != null)) {
        const session = await getStaging(claimId).catch(() => null)
        for (const key of groupsToExclude(session?.groups ?? [], ids)) {
          await reclassifyGroup(claimId, key, 'context').catch(() => null)
        }
      }

      // 2 & 3. Rows, then their photos.
      let done = 0
      let orphanRows = 0
      let reached = 0
      for (const batch of chunkPhotos(chosen)) {
        const created = await createBlankRows(
          claimId,
          batch.map((p) => ({ room: p.room })),
        )
        const { pairs, short } = pairRows(batch, created.item_ids ?? [])
        await mapLimit(pairs, ATTACH_CONCURRENCY, async ({ photo: p, rowId }) => {
          try {
            await attachItemPhotos(rowId, [p.photo_id])
            done += 1
          } catch {
            orphanRows += 1
          }
          setPromoting({ done: done + orphanRows, total: chosen.length })
        })
        reached += pairs.length
        if (short) break
      }
      return { done, orphanRows, skipped: chosen.length - reached }
    },
    onSuccess: (outcome) => {
      setPicked(new Set())
      setArmBulk(false)
      setPromoteNote(promoteSummary(outcome))
      void queryClient.invalidateQueries({ queryKey: ['claim-photos', claimId] })
      void queryClient.invalidateQueries({ queryKey: ['claim-items-flat', claimId] })
      void queryClient.invalidateQueries({ queryKey: ['claim-items', claimId] })
      void queryClient.invalidateQueries({ queryKey: ['claim', claimId] })
      void queryClient.invalidateQueries({ queryKey: ['staging', claimId] })
    },
    onError: (e: unknown) =>
      setPromoteNote(
        `Could not finish making line items${e instanceof Error ? ` — ${e.message}` : ''}. Any lines already created are on the worksheet.`,
      ),
    onSettled: () => setPromoting(null),
  })

  const visible = useMemo(() => {
    let out = photos
    if (state) out = out.filter((p) => bucketOf(p) === state)
    if (room) out = out.filter((p) => p.room === room)
    const needle = q.trim().toLowerCase()
    if (needle) {
      out = out.filter((p) => {
        const it = itemForPhoto(p, byId)
        /*
         * THE LINE NUMBER IS WHAT THE TILE IS LABELLED WITH, so it is what
         * people type. Both forms are matched: the padded one the label shows
         * ("Line 0183") and the bare one ("183"), because an adjuster reading
         * a number off a worksheet row or an export does not retype the zeros.
         * Padded covers bare by substring anyway -- "183" is inside "0183" --
         * but the bare form is listed so a line past 9999 still matches.
         */
        const padded = it?.line_no == null ? null : String(it.line_no).padStart(4, '0')
        return [
          it?.description,
          it?.suggested_description,
          it?.make_mfr,
          it?.model_number,
          it?.category,
          p.room,
          p.note,
          `photo ${p.photo_id}`,
          padded && `line ${padded}`,
          it?.line_no == null ? null : String(it.line_no),
        ]
          .filter(Boolean)
          .some((s) => String(s).toLowerCase().includes(needle))
      })
    }
    return out
  }, [photos, state, room, q, byId])

  /*
   * WHAT SELECT-ALL MEANS: everything on screen that backs no line.
   *
   * Derived from `visible`, so it tracks the facet, the room and the search
   * box -- and from `item_id == null` rather than the staging bucket, because
   * a photo unlinked from a row is just as promotable as one that never got
   * there. A photo that already backs a line gets no checkbox at all: two
   * worksheet rows for one object is the one outcome rule 1 forbids.
   */
  const selectable = useMemo(() => promotablePhotos(visible), [visible])
  const chosen = useMemo(
    () => selectable.filter((p) => picked.has(p.photo_id)),
    [selectable, picked],
  )
  const allPicked = selectable.length > 0 && chosen.length === selectable.length

  /**
   * WHICH OF THE SELECTED CAN ACTUALLY BE DELETED.
   *
   * Same test the detail panel applies to its own Delete button, lifted to the
   * selection: the photo belongs to the CURRENT staging session and that
   * session has not been processed. `deleteStagingPhoto` is the only removal
   * the API offers, and it only reaches a staged photo.
   *
   * Everything else selected stays -- a promoted photo has no delete endpoint
   * at all and must not (rule 22: in a property claim evidence is excluded
   * from the worksheet, never destroyed), and a photo from a session that has
   * already run is past the point where staging can act on it. The bar says
   * how many are in that position rather than quietly deleting fewer than the
   * number on the button.
   *
   * Same cache key as the detail panel and the pending alert, so this is
   * almost always already in hand rather than another request.
   */
  const session = useQuery({
    queryKey: ['staging', claimId],
    queryFn: () => getStaging(claimId),
    retry: retryUnlessMissing,
    staleTime: 30_000,
  })
  const liveSession = session.data?.status !== 'processed' ? session.data : null
  const deletable = useMemo(
    () => chosen.filter((p) => liveSession != null && p.session_id === liveSession.id),
    [chosen, liveSession],
  )
  const undeletable = chosen.length - deletable.length

  const focus = focused == null ? null : (photos.find((p) => p.photo_id === focused) ?? null)
  const focusItem = focus ? itemForPhoto(focus, byId) : null

  /**
   * THE PANEL FOLLOWS THE FILTER.
   *
   * Focusing a photo and then narrowing the filter past it left the panel
   * showing a photo with no tile highlighted anywhere in the grid -- correct
   * in the sense that you did select it, and indistinguishable from a glitch.
   * It now moves to the first photo that does match, and shuts when nothing
   * does.
   *
   * ⚠️ Returns early when `focused` is already null, which is what keeps the
   * close button working. Without that guard this would re-open the panel on
   * the first visible photo the moment it was closed -- the same trap the
   * auto-open fell into, from the other direction.
   */
  useEffect(() => {
    if (focused == null) return
    if (visible.some((p) => p.photo_id === focused)) return
    setFocused(visible.length > 0 ? visible[0].photo_id : null)
  }, [visible, focused])

  // Lazy window: extend when the sentinel scrolls in.
  const sentinel = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const el = sentinel.current
    if (!el || shown >= visible.length) return
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) setShown((n) => Math.min(n + PAGE, visible.length))
      },
      { rootMargin: '400px' },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [shown, visible.length])

  const heading = state
    ? (facets.find((f) => f.key === state)?.label ?? 'Photos')
    : room
      ? room
      : 'All photos'

  if (claimError instanceof ApiError && claimError.isMissing) {
    return <ClaimMissing claimId={claimId} />
  }

  return (
    <div className="k-photos">
      <AppHeader
        actions={
          <Link className="k-btn" to={`/claims/${claimId}`}>
            Open worksheet →
          </Link>
        }
      />

      <ClaimTabs
        active="Photos"
        claimId={claimId}
        itemCount={claim?.item_count}
        photoCount={claim?.photo_count}
      />

      {/* Photos waiting in Group & stage: the way back, said plainly. */}
      <PendingStagingAlert claimId={claimId} className="k-alert--banner" />

      <div className="k-photos-body">
        <aside className="k-photos-side">
          <div style={{ padding: '16px 16px 8px' }}>
            <div className="k-photos-side-h">Where it sits</div>
            {/* The design's facets (matched / unmatched / low confidence /
                scene / duplicate) are not fields on this payload -- see
                stateFacets(). These are the three states the API derives. */}
            {facets.map((f) => (
              <button
                key={f.key}
                type="button"
                title={f.blurb}
                onClick={() => setState(state === f.key ? null : f.key)}
                className={'k-photos-filter' + (state === f.key ? ' k-photos-filter--on' : '')}
              >
                <span style={{ flex: 1, fontSize: 12.5, color: 'inherit' }}>{f.label}</span>
                <Badge tone={f.key === 'attached' ? 'ok' : 'quiet'}>{f.n}</Badge>
              </button>
            ))}
          </div>

          <div style={{ padding: '12px 16px 16px', borderTop: '1px solid var(--k-line)' }}>
            <div className="k-photos-side-h">Room</div>
            {rooms ? (
              <>
                <button
                  type="button"
                  onClick={() => setRoom(null)}
                  className={'k-photos-filter' + (room === null ? ' k-photos-filter--on' : '')}
                >
                  <span style={{ flex: 1, fontSize: 12.5, color: 'inherit' }}>All</span>
                  <span className="k-mono" style={{ fontSize: 11, color: 'var(--k-fg-4)' }}>
                    {photos.length}
                  </span>
                </button>
                {rooms.map((r) => (
                  <button
                    key={r.name}
                    type="button"
                    onClick={() => setRoom(room === r.name ? null : r.name)}
                    className={'k-photos-filter' + (room === r.name ? ' k-photos-filter--on' : '')}
                  >
                    <span style={{ flex: 1, fontSize: 12.5, color: 'inherit' }}>{r.name}</span>
                    <span className="k-mono" style={{ fontSize: 11, color: 'var(--k-fg-4)' }}>
                      {r.n}
                    </span>
                  </button>
                ))}
              </>
            ) : (
              /* Rooms are tagged per upload BATCH. Nothing sends that field
                 yet, so every photo comes back room: null -- and a sidebar of
                 one bucket called "—" is furniture pretending to be a filter. */
              <p
                style={{
                  fontSize: 11.5,
                  color: 'var(--k-fg-4)',
                  lineHeight: 1.5,
                  margin: '4px 0 0',
                }}
              >
                No rooms on this claim. Rooms are set per batch when photos are
                uploaded — tag the next drop and they will filter here.
              </p>
            )}
          </div>
        </aside>

        <div className="k-photos-main">
          <div className="k-photos-toolbar">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <h2
                style={{
                  fontFamily: 'var(--k-font-display)',
                  fontWeight: 400,
                  fontSize: 22,
                  letterSpacing: '-0.018em',
                  margin: 0,
                }}
              >
                {heading}
              </h2>
              <Badge tone="quiet">
                {visible.length} {visible.length === 1 ? 'photo' : 'photos'}
              </Badge>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <div className="k-search" style={{ minWidth: 220 }}>
                <Icon d={I.search} size={12} />
                <input
                  placeholder="Search by line no., item, make, model, room…"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                />
              </div>
              <div
                style={{
                  display: 'flex',
                  gap: 4,
                  padding: 2,
                  background: 'var(--k-bg-2)',
                  borderRadius: 6,
                }}
              >
                <button type="button" className="k-seg k-seg--on">
                  Grid
                </button>
                {/* Kept disabled, as designed: the photo payload carries no
                    capture timestamp and no GPS, so neither view has a source. */}
                <button
                  type="button"
                  className="k-seg"
                  disabled
                  title="Needs a capture timestamp — the photo payload carries none"
                >
                  Timeline
                </button>
                <button
                  type="button"
                  className="k-seg"
                  disabled
                  title="Needs GPS on the photo — most captures do not carry it"
                >
                  Map
                </button>
              </div>
            </div>
          </div>

          {/*
            * `|| promoteNote`, and the reason is the success path itself.
            *
            * The bar used to render on `selectable.length > 0` alone, so
            * promoting EVERY selected photo emptied the set, unmounted the
            * bar, and took the "Created 51 lines" summary with it -- the
            * outcome vanished at exactly the moment there was most to
            * report, the orphan-row count included, which is the one thing
            * an adjuster must not miss. Found on the first live run.
            */}
          {(selectable.length > 0 || promoteNote) && joined ? (
            <div className={`k-photo-selbar ${picked.size > 0 ? 'k-photo-selbar--on' : ''}`}>
              {selectable.length === 0 ? null : (
                <label
                  style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}
                >
                <input
                  type="checkbox"
                  checked={allPicked}
                  /* Some-but-not-all reads as a third state, and a plain
                     checked box there would claim more than is true. */
                  ref={(el) => {
                    if (el) el.indeterminate = picked.size > 0 && !allPicked
                  }}
                  onChange={() =>
                    setPicked(allPicked ? new Set() : new Set(selectable.map((p) => p.photo_id)))
                  }
                />
                {picked.size > 0 ? (
                  <span>
                    <span className="k-photo-selbar-n">{fmtInt(picked.size)}</span> selected
                  </span>
                ) : (
                  <span>
                    Select all {fmtInt(selectable.length)} backing no line
                    {selectable.length === visible.length ? '' : ' here'}
                  </span>
                )}
                </label>
              )}
              <span className="k-photo-selbar-sp" />
              {picked.size > 0 ? (
                <>
                  <button
                    type="button"
                    className="k-btn k-btn--sm k-btn--ghost"
                    disabled={promoteMany.isPending || deleteMany.isPending}
                    onClick={() => {
                      setPicked(new Set())
                      setArmBulk(false)
                      setArmDeleteMany(false)
                    }}
                  >
                    {armBulk || armDeleteMany ? 'Cancel' : 'Clear'}
                  </button>
                  {/* Deleting is permanent and has no bulk undo, so it arms at
                      ANY count -- unlike Make N line items, which only asks
                      past BULK_CONFIRM_AT because creating rows is reversible
                      one row at a time. Hidden entirely when nothing selected
                      can be deleted, rather than offered and then refused. */}
                  {deletable.length > 0 ? (
                    <button
                      type="button"
                      className="k-btn k-btn--sm k-btn--danger"
                      disabled={promoteMany.isPending || deleteMany.isPending}
                      title="Removes these photos from the claim for good. Only photos still in staging can be deleted."
                      onClick={() => {
                        if (!armDeleteMany) {
                          setArmDeleteMany(true)
                          return
                        }
                        deleteMany.mutate(deletable)
                      }}
                    >
                      {deleting
                        ? `Deleting ${fmtInt(deleting.done)} of ${fmtInt(deleting.total)}…`
                        : armDeleteMany
                          ? `Yes — delete ${fmtInt(deletable.length)} permanently`
                          : `Delete ${fmtInt(deletable.length)} photo${deletable.length === 1 ? '' : 's'}`}
                    </button>
                  ) : null}
                  {/* One extra click past 50, and only past 50 (see
                      BULK_CONFIRM_AT). Nothing here is a readiness gate --
                      rule 16 -- it guards against the stray click that
                      creates a thousand rows there is no bulk way to undo. */}
                  <button
                    type="button"
                    className="k-btn k-btn--sm"
                    disabled={promoteMany.isPending || deleteMany.isPending}
                    title="Creates one blank worksheet line per photo, for you to describe and price"
                    onClick={() => {
                      if (needsConfirm(chosen.length) && !armBulk) {
                        setArmBulk(true)
                        return
                      }
                      promoteMany.mutate(chosen)
                    }}
                  >
                    {promoting
                      ? `Creating ${fmtInt(promoting.done)} of ${fmtInt(promoting.total)}…`
                      : armBulk
                        ? `Yes — create ${fmtInt(picked.size)} blank lines`
                        : `Make ${fmtInt(picked.size)} line item${picked.size === 1 ? '' : 's'}`}
                  </button>
                </>
              ) : null}
              {picked.size > 0 ? (
                <p className="k-photo-selnote">
                  {armDeleteMany
                    ? 'This removes the photos from the claim for good. It cannot be undone.'
                    : promoteCostNote}
                </p>
              ) : null}
              {/* Said plainly rather than letting the Delete button's count
                  quietly disagree with the selection count above it. */}
              {picked.size > 0 && undeletable > 0 ? (
                <p className="k-photo-selnote" style={{ color: 'var(--k-fg-3)' }}>
                  {fmtInt(undeletable)} of the {fmtInt(picked.size)} selected
                  {undeletable === 1 ? ' is' : ' are'} not in the current staging batch, so
                  {undeletable === 1 ? ' it' : ' they'} cannot be deleted here — a photo stays on
                  the claim once its batch has been processed.
                </p>
              ) : null}
              {promoteNote ? (
                <p className="k-photo-selnote" style={{ color: 'var(--k-fg-2)' }}>
                  {promoteNote}{' '}
                  <Link className="k-link" to={`/claims/${encodeURIComponent(claimId)}`}>
                    Open the worksheet →
                  </Link>
                </p>
              ) : null}
            </div>
          ) : null}

          {error ? (
            <p style={{ fontSize: 12.5, color: 'var(--k-danger)' }}>
              Could not load photos. {(error as Error).message}
            </p>
          ) : !joined ? (
            /* Both queries, not just the photos -- see `joined`. Painting the
               grid on the photos alone is what produced the flash of internal
               ids and the reshuffle that followed it. */
            <p style={{ fontSize: 12.5, color: 'var(--k-fg-4)' }}>Loading photos…</p>
          ) : visible.length === 0 ? (
            <p style={{ fontSize: 12.5, color: 'var(--k-fg-4)' }}>
              {photos.length === 0
                ? 'No photos on this claim yet.'
                : 'No photos match that filter.'}
            </p>
          ) : (
            <div
              className={`k-photos-grid ${picked.size > 0 ? 'k-photos-grid--picking' : ''}`}
            >
              {visible.slice(0, shown).map((p) => {
                const pickable = p.item_id == null
                const on = picked.has(p.photo_id)
                return (
                  <div
                    key={p.photo_id}
                    className={`k-photo-cell ${on ? 'k-photo-cell--on' : ''}`}
                  >
                    {/* Outside the tile, never inside it: the tile is a
                        <button> and nesting one inside another is markup the
                        browser un-nests, which would leave this unclickable. */}
                    {pickable ? (
                      <button
                        type="button"
                        className={`k-photo-pick ${on ? 'k-photo-pick--on' : ''}`}
                        aria-pressed={on}
                        aria-label={on ? 'Deselect this photo' : 'Select this photo'}
                        onClick={() =>
                          setPicked((prev) => {
                            const next = new Set(prev)
                            if (!next.delete(p.photo_id)) next.add(p.photo_id)
                            return next
                          })
                        }
                      >
                        <Icon d={on ? I.check : I.plus} size={12} />
                      </button>
                    ) : null}
                    <PhotoTile
                      photo={p}
                      item={itemForPhoto(p, byId)}
                      lineNo={p.item_id == null ? undefined : lineNos.get(p.item_id)}
                      frames={p.item_id == null ? 0 : (frames.get(p.item_id) ?? 0)}
                      frameNo={frameNos.get(p.photo_id)}
                      on={p.photo_id === focused}
                      onOpen={() => setFocused(p.photo_id)}
                    />
                  </div>
                )
              })}
            </div>
          )}

          {shown < visible.length ? (
            <div ref={sentinel} className="k-photos-more">
              <span className="k-spinner" /> {shown} of {visible.length}
            </div>
          ) : null}
        </div>

        {focus ? (
          <PhotoDetail
            photo={focus}
            item={focusItem}
            lineNo={focus.item_id == null ? undefined : lineNos.get(focus.item_id)}
            /* Every frame of the same line, so the panel can page through a
               merged set instead of naming one it cannot reach. */
            siblings={
              focus.item_id == null
                ? [focus]
                : photos.filter((p) => p.item_id === focus.item_id)
            }
            onSelectPhoto={(id) => setFocused(id)}
            claimId={claimId}
            onFull={() => setFull(true)}
            onClose={() => setFocused(null)}
            onWorksheet={() => navigate(`/claims/${claimId}?item=${focus.item_id}`)}
          />
        ) : null}
      </div>

      {full && focus ? (
        <FullView
          photo={focus}
          list={visible}
          onGo={(id) => setFocused(id)}
          onClose={() => setFull(false)}
        />
      ) : null}
    </div>
  )
}

// --------------------------------------------------------------------------

/**
 * What an item is called on this screen: the description on the line, which
 * is Vision's `suggested_description` copied in at promote (and any edit the
 * adjuster has made since) -- so a scraped or photographed item reads by name.
 *
 * Two fallbacks the old `??` chain got wrong. A `needs_manual` row can carry
 * an EMPTY-STRING description (rule 2b), which `??` does not skip, so the
 * title rendered blank. And the last resort was `Line ${item.id}`, the
 * database row id -- "Line 3886" for what the worksheet calls #40. It now uses
 * the worksheet's own line number, and says "Not identified" without one.
 */
function itemTitle(item: ClaimItem, lineNo?: number): string {
  const name = item.description?.trim() || item.suggested_description?.trim()
  if (name) return name
  return lineNo ? `Line ${lineNo} · not identified` : 'Not identified'
}

function PhotoTile({
  photo,
  item,
  lineNo,
  frames,
  frameNo,
  on,
  onOpen,
}: {
  photo: ClaimPhoto
  item: ClaimItem | null
  lineNo?: number
  frames: number
  /** Which shot of its line this is, when the line has more than one. */
  frameNo?: number
  on: boolean
  onOpen: () => void
}) {
  const { ref, src, onError } = useThumb<HTMLButtonElement>(photo.photo_id)

  const bucket = bucketOf(photo)
  const caption = item
    ? itemTitle(item, lineNo)
    : bucket === 'pending'
      ? 'In staging — no line item from it'
      : 'Backs no line item'

  return (
    <button ref={ref} type="button" onClick={onOpen} className={`k-photo ${on ? 'k-photo--on' : ''}`}>
      <div style={{ position: 'relative', borderRadius: 6, overflow: 'hidden' }}>
        {src && isPdfUrl(src) ? (
          /* A PDF receipt (§5e): no thumbnail exists. Not a link here -- the
             tile is a button that opens the panel, which links the PDF. */
          <ReceiptPdfTile url={src} link={false} style={{ aspectRatio: '1', height: 'auto' }} />
        ) : src ? (
          <img
            src={src}
            onError={onError}
            /* The caption is this tile's STATUS ("Backs no line item"), which
               as alt text described the tile rather than the picture -- and on
               a broken image it was all you saw. A thumbnail beside its own
               caption adds nothing for a screen reader. */
            alt=""
            style={{ width: '100%', aspectRatio: '1', objectFit: 'cover', display: 'block' }}
          />
        ) : (
          <div
            style={{ width: '100%', aspectRatio: '1', background: 'var(--k-bg-3)' }}
            aria-hidden
          />
        )}
        <div className="k-photo-tl">
          {/* Amber is reserved for special limits (rule 6), and this payload
              carries no such flag -- so nothing here is amber. */}
          {frames > 1 ? (
            <Badge tone="quiet">
              {frameNo ? `Frame ${frameNo} of ${frames}` : `${frames} frames`}
            </Badge>
          ) : null}
          {bucket === 'pending' ? <Badge tone="quiet">Staging</Badge> : null}
        </div>
        <div className="k-photo-bl">
          <span
            style={{
              background: 'rgba(0,0,0,0.6)',
              color: '#fff',
              padding: '2px 6px',
              borderRadius: 3,
              fontSize: 10.5,
              fontFamily: 'var(--k-font-mono)',
            }}
          >
            {/* Rule 1: a photo backs at most one item. Never a count above 1. */}
            {photo.item_id != null ? '1 item' : '—'}
          </span>
        </div>
      </div>
      <div style={{ padding: '6px 4px 0' }}>
        <div
          className="k-mono"
          style={{
            fontSize: 11,
            color: 'var(--k-fg-4)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {/*
            * LEAD WITH THE LINE NUMBER. This said "Photo 6237", a database id
            * that appears on no other screen and matches nothing the adjuster
            * can look up -- the payload carries no filename, so the id was
            * reached for as the only identifier available. But a photo's
            * identity here is the line it backs, which IS on the worksheet and
            * IS on the export. The id stays, in brackets, because support asks
            * for it; it just stops being the headline.
            */}
          {photo.room ? `${photo.room} · ` : ''}
          {lineNo ? `Line ${String(lineNo).padStart(4, '0')}` : `Photo ${photo.photo_id}`}
        </div>
        <div
          style={{
            fontSize: 12,
            color: item ? 'var(--k-fg)' : 'var(--k-fg-4)',
            marginTop: 1,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {caption}
        </div>
      </div>
    </button>
  )
}

// --------------------------------------------------------------------------

/**
 * The photo panel, rebuilt around what an adjuster actually does here
 * (owner, 2026-10-06): see the picture, see which LINE it is, page through the
 * other frames of a merged set, jump to that line on the worksheet, save the
 * file, and close the thing.
 *
 * What came out, and why: a "State" row reading "Backs a line", and a "Batch"
 * row reading "Session 86". Both are our vocabulary for our own plumbing. The
 * state is already said in words at the top of the panel, and the session id
 * identifies an upload batch an adjuster never refers to. The owner's verdict
 * was blunt and right -- "not what a front end person needs to see".
 */
function PhotoDetail({
  photo,
  item,
  lineNo,
  siblings,
  onSelectPhoto,
  claimId,
  onFull,
  onClose,
  onWorksheet,
}: {
  photo: ClaimPhoto
  item: ClaimItem | null
  lineNo?: number
  /** Every photo backing the same line, in order. At least this one. */
  siblings: ClaimPhoto[]
  onSelectPhoto: (photoId: number) => void
  claimId: string
  onFull: () => void
  onClose: () => void
  onWorksheet: () => void
}) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const { ref, src, onError } = useThumb<HTMLDivElement>(photo.photo_id)
  const [notice, setNotice] = useState<string | null>(null)
  const bucket = bucketOf(photo)

  /*
   * CAN STAGING EVEN SHOW THIS PHOTO? Usually not, and we were sending
   * people there anyway.
   *
   * `GET /v1/claims/{id}/staging` answers with the claim's LATEST session and
   * nothing else, while a claim has many (rule 22: a second drop appends). An
   * excluded set's photo is also byte-identical to a never-processed one on
   * this payload -- both read `state: 'staged', status: 'clustered'` forever
   * (see bucketOf) -- so the photo alone cannot say which it is.
   *
   * "Find it in staging" therefore fired for all of them, and for most it
   * landed on a different session, where the photo is not present and nothing
   * can be selected. Owner, having followed it: "it sends me to staging and i
   * see them all and I can click on them but I can't do anything to them
   * there as well... my only option is to go back to worksheet which doesn't
   * help me." He was looking at another session's photos the whole time.
   *
   * The session answers it, so fetch it: same cache key as staging and the
   * pending alert, so it is usually already in hand.
   */
  const staged = useQuery({
    queryKey: ['staging', claimId],
    queryFn: () => getStaging(claimId),
    enabled: bucket === 'pending',
    retry: retryUnlessMissing,
    staleTime: 30_000,
  })
  const inLatest = staged.data != null && staged.data.id === photo.session_id
  /** Staging can show it AND still act on it. */
  const liveInStaging = inLatest && staged.data?.status !== 'processed'
  /** Its own session ran, so its set was excluded. */
  const setAside = inLatest && staged.data?.status === 'processed'

  /**
   * The only removal this screen offers.
   *
   * There is no endpoint that deletes a promoted photo, and that is deliberate:
   * in a property claim evidence is excluded from the worksheet, never
   * destroyed (rule 22). Detaching leaves the capture on the claim, where it
   * comes back as `unattached` and can be pointed at another line. The design's
   * "Delete photo" button and its "deleting is permanent" copy would describe
   * something the API does not do.
   */
  const [saving, setSaving] = useState(false)

  /**
   * Fetch the signed URL and hand the bytes to the browser.
   *
   * Through fetch rather than an <a download>: the URL is cross-origin signed
   * storage, where the download attribute is ignored and the browser navigates
   * to the image instead -- which on this screen means losing the claim.
   */
  const savePhoto = async () => {
    if (!src) return
    setSaving(true)
    try {
      const res = await fetch(src)
      if (!res.ok) throw new Error(String(res.status))
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = lineNo
        ? `line-${String(lineNo).padStart(4, '0')}-photo-${photo.photo_id}.jpg`
        : `photo-${photo.photo_id}.jpg`
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
    } catch {
      setNotice('Could not save that photo — try opening it larger and saving from there.')
    } finally {
      setSaving(false)
    }
  }

  /**
   * PROMOTE A STAGING PHOTO TO A LINE ITEM, without the trip to staging.
   *
   * It lands in exactly the state a `needs_manual` row lands in -- a blank line
   * with the photo in the panel and every field an editable placeholder -- so
   * there is no new concept here, only a second way into a state the adjuster
   * already knows (owner's framing, and it is the right one).
   *
   * ORDER MATTERS, and the dangerous state must never be the resting one:
   *
   *   1. exclude the photo's set from staging, IF it is still live. A set left
   *      as `item` in an unprocessed session would promote this photo a second
   *      time, and two line items for one photo is a double-count on a
   *      carrier-facing document.
   *   2. create the row and attach the photo.
   *
   * If step 2 fails you are left with an excluded set -- visible in staging and
   * reversible with one click. Done the other way round, a failure leaves a
   * photo silently queued to be promoted twice, with nothing on screen saying
   * so.
   *
   * The staging lookup is only needed because ClaimPhoto carries no group key
   * (BACKEND-PROMPTS 18): there is no way to tell an already-excluded set from
   * a live one without fetching the session.
   *
   * NO VISION. The attach route is explicit that it neither identifies nor
   * re-values, and no endpoint runs Vision outside the staging pipeline. The
   * row gets the picture; the description is the adjuster's, and pricing
   * follows from it the way a written-import row prices.
   */
  const promote = useMutation({
    mutationFn: async () => {
      if (photo.session_id != null) {
        const session = await getStaging(claimId).catch(() => null)
        const group = session?.groups?.find((g) =>
          g.photos.some((p) => p.id === photo.photo_id),
        )
        // Already context/duplicate -> promoting it again yields nothing, so
        // there is nothing to guard against and nothing to change.
        if (group && group.kind === 'item') {
          await reclassifyGroup(claimId, group.group_key, 'context')
        }
      }
      const created = await createBlankRow(claimId)
      const rowId = created.item_ids?.[0]
      if (rowId === undefined) throw new Error('No row was created')
      await attachItemPhotos(rowId, [photo.photo_id])
      return rowId
    },
    onSuccess: (rowId) => {
      void queryClient.invalidateQueries({ queryKey: ['claim-photos', claimId] })
      void queryClient.invalidateQueries({ queryKey: ['claim-items-flat', claimId] })
      void queryClient.invalidateQueries({ queryKey: ['claim-items', claimId] })
      void queryClient.invalidateQueries({ queryKey: ['claim', claimId] })
      // Straight to the row, with the description waiting -- the next thing to
      // do is type it, and it is on another screen.
      navigate(`/claims/${encodeURIComponent(claimId)}?item=${rowId}`)
    },
    onError: () =>
      setNotice('Could not make a line item from that photo. Nothing was changed.'),
  })

  /*
   * DELETE A STAGED PHOTO, from the screen the adjuster is already on.
   *
   * Owner, twice: "I should have control over photos, can delete, etc from
   * photos tab." This is the half of that which exists -- the API deletes a
   * staging photo and refuses (409) once it is promoted or its session has
   * run, which is rule 22 holding: processed evidence is excluded from the
   * worksheet, never destroyed. So the button is offered on exactly the
   * photos the server will accept, and a 409 that slips through anyway (the
   * session processed in another tab) is surfaced in the server's own words
   * rather than swallowed.
   */
  const [armDelete, setArmDelete] = useState(false)
  const removePhoto = useMutation({
    mutationFn: () => deleteStagingPhoto(claimId, photo.photo_id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['claim-photos', claimId] })
      void queryClient.invalidateQueries({ queryKey: ['staging', claimId] })
      void queryClient.invalidateQueries({ queryKey: ['claim', claimId] })
      onClose()
    },
    onError: (e: unknown) => {
      setArmDelete(false)
      setNotice(
        e instanceof ApiError && e.status === 409
          ? deleteConflictCopy(e.detail)
          : 'Could not delete that photo. Nothing was changed.',
      )
    },
  })

  const unlink = useMutation({
    mutationFn: () => detachItemPhotos(item!.id, [photo.photo_id]),
    onSuccess: () => {
      setNotice('Unlinked. The photo stays on the claim, backing nothing.')
      void queryClient.invalidateQueries({ queryKey: ['claim-photos', claimId] })
      void queryClient.invalidateQueries({ queryKey: ['claim-items-flat', claimId] })
    },
    onError: () => setNotice('Could not unlink that photo.'),
  })

  return (
    <aside className="k-photos-detail">
      <div className="k-exp-det-hd">
        <div style={{ minWidth: 0 }}>
          {/* The LINE leads. The photo id is support's handle, not the
              adjuster's, and it was the first thing on the panel. */}
          <div className="k-mono" style={{ fontSize: 11, color: 'var(--k-fg-4)' }}>
            {lineNo ? `Line ${String(lineNo).padStart(4, '0')}` : `Photo ${photo.photo_id}`}
            {photo.room ? ` · ${photo.room}` : ''}
          </div>
          <div style={{ fontSize: 14, fontWeight: 600, marginTop: 2 }}>
            {item
              ? itemTitle(item, lineNo)
              : bucket === 'pending'
                ? 'Not processed yet'
                : 'Backs no line item'}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 2, flexShrink: 0 }}>
          <button
            type="button"
            className="k-icon-btn"
            onClick={onFull}
            title="Open larger"
            disabled={!src}
          >
            <Icon d={I.expand} size={13} />
          </button>
          {/* It could not be dismissed at all. */}
          <button type="button" className="k-icon-btn" onClick={onClose} title="Close" aria-label="Close">
            <Icon d={I.close} size={13} />
          </button>
        </div>
      </div>

      <div ref={ref} style={{ padding: 14, borderBottom: '1px solid var(--k-line)' }}>
        {src && isPdfUrl(src) ? (
          <ReceiptPdfTile
            url={src}
            style={{ aspectRatio: '4/3', height: 'auto', borderRadius: 8, border: '1px solid var(--k-line)' }}
          />
        ) : src ? (
          <img
            src={src}
            onError={onError}
            alt=""
            style={{ width: '100%', borderRadius: 8, display: 'block', background: 'var(--k-bg-3)' }}
          />
        ) : (
          <div style={{ width: '100%', aspectRatio: '4/3', borderRadius: 8, background: 'var(--k-bg-3)' }} />
        )}

        {/* The merged frames, reachable. This said "Frame 1 of 2" and gave no
            way to see frame 2 -- the exact thing merging two photos is for. */}
        {siblings.length > 1 ? (
          <div className="k-insp-strip" style={{ marginTop: 10 }}>
            {siblings.map((sib, i) => (
              <PanelThumb
                key={sib.photo_id}
                photo={sib}
                n={i + 1}
                on={sib.photo_id === photo.photo_id}
                onPick={() => onSelectPhoto(sib.photo_id)}
              />
            ))}
          </div>
        ) : null}
      </div>

      <div style={{ padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        {/* GONE: "State: Backs a line" restated the sentence directly above it,
            and "Batch: Session 86" named an upload batch nobody refers to.
            Confidence stays -- it is about the identification, which is a thing
            an adjuster acts on. */}
        {item?.confidence != null || siblings.length > 1 ? (
          <div className="k-exp-meta">
            {siblings.length > 1 ? (
              <div>
                <span>Frame</span>
                <span className="k-mono">
                  {siblings.findIndex((p) => p.photo_id === photo.photo_id) + 1} of{' '}
                  {siblings.length}
                </span>
              </div>
            ) : null}
            {item?.confidence != null ? (
              <div>
                <span>Confidence</span>
                <span style={{ fontSize: 11.5 }}>{fmtConfidence(item.confidence)}</span>
              </div>
            ) : null}
          </div>
        ) : null}

        {photo.note ? (
          <div>
            <div className="k-photos-side-h">Note from capture</div>
            <p style={{ fontSize: 12.5, color: 'var(--k-fg-2)', lineHeight: 1.55, margin: 0 }}>
              {photo.note}
            </p>
          </div>
        ) : null}

        <div>
          <div className="k-photos-side-h">
            {item ? 'Replacement cost value' : 'No item priced from this photo'}
          </div>

          {item ? (
            <>
              <div className="k-hv-row" style={{ borderBottom: '1px solid var(--k-line)' }}>
                <span style={{ flex: 1, fontSize: 11.5, color: 'var(--k-fg-4)' }}>
                  {item.make_mfr ?? 'Line'} {item.model_number ?? ''}
                </span>
                <span className="k-mono" style={{ fontSize: 14, fontWeight: 600 }}>
                  {/* needs_manual lines are unpriced, not broken (rule 12). */}
                  {item.rcv_total_incl == null ? '—' : fmtUSD(item.rcv_total_incl)}
                </span>
              </div>
              <button
                type="button"
                className="k-link"
                style={{ marginTop: 10, display: 'inline-flex' }}
                onClick={onWorksheet}
                title="Open this item on the worksheet to edit it"
              >
                Go to worksheet <Icon d={I.chevright} size={11} />
              </button>
            </>
          ) : bucket === 'pending' ? (
            /*
             * SAY WHICH, AND ONLY OFFER THE LINK WHEN IT GOES SOMEWHERE.
             *
             * This gave both reasons at once -- "the session has not been
             * processed yet, or its set was set aside" -- and pointed at
             * staging for either. Two thirds of the time that is a dead end
             * (see the reachability note above). Now the link appears only
             * when staging holds this photo's session AND can still act on
             * it; otherwise the panel names the reason and points at its own
             * footer, where "Make this a line item" resolves it without a
             * trip anywhere.
             */
            <div style={{ fontSize: 12, color: 'var(--k-fg-3)', lineHeight: 1.55 }}>
              {liveInStaging ? (
                <>
                  This photo is in a staging session that has not been processed yet, so it has
                  produced no line item. Group &amp; stage is where that is decided.
                  <div style={{ marginTop: 8 }}>
                    {/* Carries the photo id so staging can scroll to ITS set and
                        mark it. "Open staging" landed you at the top of a
                        200-set grid to go hunting for the one you came from. */}
                    <Link
                      className="k-link"
                      to={`/claims/${claimId}/staging?photo=${photo.photo_id}&from=photos`}
                    >
                      Find it in staging <Icon d={I.chevright} size={11} />
                    </Link>
                  </div>
                </>
              ) : (
                <>
                  {setAside
                    ? 'Its set was set aside as a context shot or a duplicate when this upload was processed, so it produced no line item.'
                    : staged.isPending
                      ? 'This photo produced no line item.'
                      : 'This photo came in on an earlier upload, which has already been processed, so it produced no line item.'}{' '}
                  It adds nothing to the claim total, and nothing in Group &amp; stage can change
                  that now — it only ever shows the most recent upload. To put this photo on
                  the worksheet, use <strong>Make this a line item</strong> below.
                </>
              )}
            </div>
          ) : (
            <div style={{ fontSize: 12, color: 'var(--k-fg-3)', lineHeight: 1.55 }}>
              On the claim, backing nothing — either unlinked from a line, or its
              set produced no item. Nothing was destroyed: point it at a line
              from that row’s evidence panel whenever you need it.
            </div>
          )}
        </div>

        {notice ? (
          <span style={{ fontSize: 11.5, color: 'var(--k-fg-3)' }}>{notice}</span>
        ) : null}
      </div>

      <div className="k-exp-det-foot" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {item ? (
          <button type="button" className="k-btn" onClick={onWorksheet}>
            Open line {lineNo ? String(lineNo).padStart(4, '0') : ''}
          </button>
        ) : (
          /* The resolution for a photo that produced nothing, done here rather
             than by sending someone to staging to hunt for its set. */
          <button
            type="button"
            className="k-btn"
            disabled={promote.isPending}
            title="Creates a blank worksheet line with this photo on it, for you to describe and price"
            onClick={() => promote.mutate()}
          >
            {promote.isPending ? 'Creating…' : 'Make this a line item'}
          </button>
        )}

        {/* Only where the server allows it, and never on one click -- this
            one really is gone. */}
        {liveInStaging ? (
          armDelete ? (
            <>
              <button
                type="button"
                className="k-btn k-btn--danger"
                disabled={removePhoto.isPending}
                onClick={() => removePhoto.mutate()}
              >
                {removePhoto.isPending ? 'Deleting…' : 'Delete permanently'}
              </button>
              <button type="button" className="k-btn k-btn--ghost" onClick={() => setArmDelete(false)}>
                Keep it
              </button>
            </>
          ) : (
            <button
              type="button"
              className="k-btn k-btn--ghost k-btn--danger"
              title="Removes this photo from the claim for good. Only possible before its upload is processed."
              onClick={() => setArmDelete(true)}
            >
              Delete photo
            </button>
          )
        ) : null}

        {/* SAVE. The panel could show you a photo and gave you no way to keep
            it; an adjuster emailing one shot to a carrier had to screenshot it. */}
        <button
          type="button"
          className="k-btn k-btn--ghost"
          disabled={!src || saving}
          title="Download this photo"
          onClick={() => void savePhoto()}
        >
          {saving ? 'Saving…' : 'Save photo'}
        </button>

        {item ? (
          /*
           * "Unlink from this line" named a relationship, not an outcome, and
           * did not say which line. There is no endpoint that DELETES a
           * promoted photo and that is deliberate -- in a property claim
           * evidence is excluded from the worksheet, never destroyed (rule 22)
           * -- so the honest label is what it does: takes the photo off this
           * line, leaves it on the claim.
           */
          <button
            type="button"
            className="k-btn k-btn--ghost k-btn--danger"
            disabled={unlink.isPending}
            title="The photo stays on the claim and can be pointed at another line later. Nothing is deleted."
            onClick={() => unlink.mutate()}
          >
            {unlink.isPending
              ? 'Removing…'
              : `Remove from line ${lineNo ? String(lineNo).padStart(4, '0') : ''}`}
          </button>
        ) : null}
      </div>
    </aside>
  )
}

/** One frame in the panel's strip. Its own component so each tile can observe
 *  and sign its own thumbnail. */
function PanelThumb({
  photo,
  n,
  on,
  onPick,
}: {
  photo: ClaimPhoto
  n: number
  on: boolean
  onPick: () => void
}) {
  const { ref, src, onError } = useThumb<HTMLButtonElement>(photo.photo_id)
  return (
    <button
      ref={ref}
      type="button"
      className={`k-insp-thumb${on ? ' k-insp-thumb--on' : ''}`}
      title={`Frame ${n}`}
      aria-label={`Show frame ${n}`}
      onClick={onPick}
    >
      {src && isPdfUrl(src) ? (
        <ReceiptPdfTile url={src} link={false} compact />
      ) : src ? (
        <img src={src} onError={onError} alt="" loading="lazy" decoding="async" />
      ) : (
        <span className="k-insp-thumb-skel" aria-hidden="true" />
      )}
    </button>
  )
}

// --------------------------------------------------------------------------

function FullView({
  photo,
  list,
  onGo,
  onClose,
}: {
  photo: ClaimPhoto
  list: ClaimPhoto[]
  onGo: (id: number) => void
  onClose: () => void
}) {
  const { ref, src, onError } = useThumb<HTMLDivElement>(photo.photo_id)
  const i = list.findIndex((p) => p.photo_id === photo.photo_id)

  /**
   * The ORIGINAL, when one is reachable.
   *
   * The thumbnails endpoint serves a 600x450 derivative -- fine in a grid, not
   * fine on the screen an adjuster uses to read a model number off a plate.
   * The 4000x3000 capture does exist, but the only route to it is the item
   * detail's `image_url`, which is that line's PRIMARY photo. So: fetch the
   * detail, use the original when this photo is the primary, and say so
   * plainly when it is not, rather than captioning a thumbnail "full size".
   */
  const { data: detail } = useQuery({
    queryKey: ['claim-item', photo.item_id],
    queryFn: () => api.get<ClaimItemDetail>(`/v1/claim_items/${photo.item_id}`),
    enabled: photo.item_id != null,
  })
  const isPrimary =
    detail?.photos?.find((p) => p.photo_id === photo.photo_id)?.is_primary ?? false
  const original = isPrimary ? (detail?.image_url ?? null) : null

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      if (e.key === 'ArrowLeft' && list[i - 1]) onGo(list[i - 1].photo_id)
      if (e.key === 'ArrowRight' && list[i + 1]) onGo(list[i + 1].photo_id)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [i, list, onGo, onClose])

  return (
    <div className="k-photo-full" onClick={onClose}>
      <div className="k-photo-full-in" onClick={(e) => e.stopPropagation()}>
        <div className="k-photo-full-hd">
          <span className="k-mono" style={{ fontSize: 12 }}>
            Photo {photo.photo_id}
          </span>
          {!original ? (
            <span style={{ fontSize: 11.5, color: 'var(--k-fg-4)' }}>
              {photo.item_id == null
                ? 'Preview — no full-size copy for a photo that backs no line'
                : 'Preview — the original is only served for a line’s main photo'}
            </span>
          ) : null}
          <div style={{ flex: 1 }} />
          <span className="k-mono" style={{ fontSize: 11, color: 'var(--k-fg-4)' }}>
            {i + 1} of {list.length}
          </span>
          <button
            type="button"
            className="k-icon-btn"
            onClick={() => list[i - 1] && onGo(list[i - 1].photo_id)}
            disabled={i <= 0}
            title="Previous"
          >
            <Icon d={I.chevleft} size={14} />
          </button>
          <button
            type="button"
            className="k-icon-btn"
            onClick={() => list[i + 1] && onGo(list[i + 1].photo_id)}
            disabled={i >= list.length - 1}
            title="Next"
          >
            <Icon d={I.chevright} size={14} />
          </button>
          <button type="button" className="k-icon-btn" onClick={onClose} title="Close">
            <Icon d={I.close} size={14} />
          </button>
        </div>
        <div ref={ref} style={{ minHeight: 0, display: 'grid' }}>
          {/* `original` is the item detail's own signed URL and expires the
              same way, so a failure here re-signs the thumbnail and falls back
              to it rather than leaving the lightbox blank. */}
          {isPdfUrl(original ?? src) ? (
            <ReceiptPdfTile url={(original ?? src)!} style={{ minHeight: 240 }} />
          ) : original ?? src ? (
            <img
              src={original ?? src ?? undefined}
              onError={onError}
              alt=""
              className="k-photo-full-img"
            />
          ) : null}
        </div>
      </div>
    </div>
  )
}
