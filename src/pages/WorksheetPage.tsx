import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { InfiniteData } from '@tanstack/react-query'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import Alert from '../components/Alert'
import AppHeader from '../components/AppHeader'
import PendingStagingAlert, { usePendingStaging } from '../components/PendingStagingAlert'
import ClaimMissing from '../components/ClaimMissing'
import ClaimStatusChip from '../components/ClaimStatusChip'
import ClaimTabs from '../components/ClaimTabs'
import CompsPopover from '../components/CompsPopover'
import EditableCell from '../components/EditableCell'
import ItemDrawer from '../components/ItemDrawer'
import PairPhoneModal from '../components/PairPhoneModal'
import ShareSheet from '../components/ShareSheet'
import ProposalsPanel from '../components/ProposalsPanel'
import RoomsPopover from '../components/RoomsPopover'
import ClaimStateMenu from '../components/ClaimStateMenu'
import { I, Icon } from '../components/Icon'
import { ApiError, api, retryUnlessMissing, setAnonymousMode } from '../lib/api'
import { SAMPLE_CLAIM_ID } from '../lib/worksheet-preview'
import {
  DEPR_ERROR_COPY,
  deprCellValue,
  deprChanged,
  deprEditable,
  deprOverrideBody,
  isManualDepr,
  parseDeprPercent,
} from '../lib/depr-rules'
import { fmtDate, fmtInt, fmtPct, fmtUSD } from '../lib/format'
import {
  bulkSetCategory,
  createBlankRow,
  deleteItems,
  editDisplayLine,
  overrideItem,
  retryDeferred,
} from '../lib/mutations'
import { moneyFrom } from '../lib/mutations'
import { useDepreciationRules } from '../lib/depreciation-rules'
import type { DepreciationRules } from '../lib/schedule-rules'
import ClassOptionList from '../components/ClassOptionList'
import type {
  ClaimTotals,
  MoneyBlock,
  OverrideBody,
  RetryDeferredResponse,
} from '../lib/mutations'
import { numberRows, rowInvariant, windowRange } from '../lib/rows'
import { checkTotals } from '../lib/comps-rules'
import { listProposals } from '../lib/proposals'
import { assignRoom, listRooms } from '../lib/rooms'
import { assignPlan, assignSummary } from '../lib/room-rules'
import { isReviewFilter, matchesReview, REVIEW_LABEL } from '../lib/review-filters'
import type { ReviewFilter } from '../lib/review-filters'
import type { NumberedItem } from '../lib/rows'
import { useDeferred } from '../lib/deferred'
import {
  deferredFor,
  describeLine,
  pricingState,
  reasonLines,
  retryable,
  retryCall,
  undescribed,
} from '../lib/deferred-rules'
import { CAPACITY_REASONS } from '../lib/types'
import type { ClaimItem, ClaimItemListResponse, ClaimSummary } from '../lib/types'

const PAGE_SIZE = 100

/** Server-side filter -- the API takes ?status=, so this is not a client sieve. */
const STATUS_FILTERS: [string, string][] = [
  ['', 'All rows'],
  ['needs_manual', 'Unpriced'],
  ['completed', 'Completed'],
  ['overridden', 'Overridden'],
  ['processing', 'Processing'],
  ['failed', 'Failed'],
]

/** Column order and labels, mirroring HEADERS in worksheet.jsx exactly. */
const HEADERS: [string, string][] = [
  ['k-c--check', ''],
  ['k-c--idx', '#'],
  ['k-c--room', 'Room / Area'],
  ['k-c--qty', 'Qty'],
  ['k-c--desc', 'Description'],
  ['k-c--mfr', 'Make / Mfr'],
  ['k-c--model', 'Model #'],
  ['k-c--cat', 'Content class'],
  ['k-c--rcv', 'Unit Cost'],
  ['k-c--ext', 'Ext. Cost'],
  ['k-c--tax', 'Sales Tax'],
  ['k-c--rcvtax', 'RCV + Tax'],
  ['k-c--age', 'Age'],
  ['k-c--dep', '% Depr.'],
  ['k-c--depamt', '$ Depr.'],
  ['k-c--acv', 'ACV'],
  ['k-c--src', 'Link'],
]

/**
 * Column widths in px, matching the prototype's track order. Kept numeric so a
 * header drag has a concrete value to move; --row-cols is rebuilt from these.
 */
const COL_DEFAULTS = [
  36, 46, 130, 46, 280, 130, 140, 175, 118, 96, 78, 100, 58, 84, 100, 100, 36,
]
const COL_MIN = 36
/**
 * Description is the flexible track, as in the design (minmax(200px, 2.4fr)).
 * With every track a fixed px the grid stopped filling the container, leaving
 * dead space right of the Link column that reads as a phantom column.
 */
const FLEX_COL = 4

/** Fixed row heights let the window be computed without measuring. */
/**
 * MUST equal the rendered height set in CSS. The design fixes rows at 42px
 * (comfortable) / 34px (compact); guessing 38 against content-height rows made
 * the spacers mis-size and the on-screen row count drift.
 */
const ROW_H = { comfortable: 42, compact: 34 }
const OVERSCAN = 8

/**
 * Milliseconds of poll interval to buy per loaded page.
 *
 * 2,000 puts the grid's refetch at ~30 requests a minute whatever the claim
 * size -- a quarter of the server's 120/60s. See the rows query.
 */
const POLL_MS_PER_PAGE = 2_000

export default function WorksheetPage() {
  const { claimId = '' } = useParams()
  /**
   * The public sample reads anonymously even when someone is signed in --
   * with a token the backend treats it as the user's own claim and 404s (see
   * setAnonymousMode). Set during render as well as in the effect, so the
   * queries below already go out without the token on their first fetch; the
   * cleanup restores the token before the next page's queries run.
   */
  const isSample = claimId === SAMPLE_CLAIM_ID
  if (isSample) setAnonymousMode(true)
  useEffect(() => {
    setAnonymousMode(isSample)
    return () => setAnonymousMode(false)
  }, [isSample])
  const [openRow, setOpenRow] = useState<number | null>(null)
  const [status, setStatus] = useState('')
  const [search, setSearch] = useState('')
  const [groupBy, setGroupBy] = useState(false)
  const [filterOpen, setFilterOpen] = useState(false)
  const [selected, setSelected] = useState<Set<number>>(new Set())
  /** null = every room; 'none' = the Unassigned bucket; a number = one room. */
  const [roomFilter, setRoomFilter] = useState<number | null | 'none'>(null)
  /**
   * Rows with NO DESCRIPTION — the ones that cannot price until a human types
   * something, as distinct from the ones that merely have no price.
   *
   * On a real 160-line claim 21 came back blank (`manual_reason:
   * "no_description"`) and the only way to find them was to scroll looking for
   * empty cells. "Unpriced" does not isolate them: a Jewelry line is unpriced
   * because it is appraisal-only and needs a FIGURE, while these need a
   * DESCRIPTION first and can then price themselves.
   *
   * A filter and not a badge, deliberately: rule 12 keeps the grid free of
   * needs_manual badges, and a blank cell is a thing to type into rather than
   * an error to mark up.
   */
  /**
   * The "needs a look" filter, named rather than a bare boolean.
   *
   * It is seeded from `?review=` so the export page's Review buttons land on
   * the rows they counted instead of on line 1 of the whole claim. The menu
   * toggle writes the same state, so there is one mechanism rather than a
   * URL-driven one beside a menu-driven one.
   */
  const [review, setReview] = useState<ReviewFilter>(() => {
    const want = new URLSearchParams(window.location.search).get('review')
    return isReviewFilter(want) ? want : ''
  })
  const needsDesc = review === 'no_desc'
  /** Shared cache key with RoomsPopover -- one fetch feeds both. */
  const rooms = useQuery({
    queryKey: ['rooms', claimId],
    queryFn: () => listRooms(claimId),
    enabled: !!claimId,
  })
  const [docked, setDocked] = useState(false)
  /** Fixed internal setting: the design exposes no density control. */
  const density = 'comfortable' as 'comfortable' | 'compact'
  const [cols, setCols] = useState<number[]>(COL_DEFAULTS)
  const filterRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const [sbw, setSbw] = useState(0)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportH, setViewportH] = useState(600)
  const drag = useRef<{ index: number; startX: number; startW: number } | null>(null)

  const gridStyle = {
    ['--row-cols' as string]: cols
      .map((c, i) => (i === FLEX_COL ? `minmax(${c}px, 1fr)` : `${c}px`))
      .join(' '),
    // Sum of the tracks. .k-row, .k-row--head and .k-scroll all carry this as
    // min-width, so widening a column overflows .k-grid horizontally.
    ['--k-gridw' as string]: `${cols.reduce((a, b) => a + b, 0)}px`,
    // Reserve the vertical scrollbar on the header, which is a SIBLING of the
    // scrolling body -- otherwise ACV and Link drift out of alignment.
    ['--k-sbw' as string]: `${sbw}px`,
  } as React.CSSProperties

  // Google-Sheets style: drag a header boundary, double-click to reset.
  useEffect(() => {
    const move = (e: MouseEvent) => {
      if (!drag.current) return
      const { index, startX, startW } = drag.current
      const next = Math.max(COL_MIN, startW + (e.clientX - startX))
      setCols((prev) => prev.map((c, i) => (i === index ? next : c)))
    }
    const up = () => {
      drag.current = null
      document.body.style.cursor = ''
    }
    document.addEventListener('mousemove', move)
    document.addEventListener('mouseup', up)
    return () => {
      document.removeEventListener('mousemove', move)
      document.removeEventListener('mouseup', up)
    }
  }, [])

  const startResize = (index: number, e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    drag.current = { index, startX: e.clientX, startW: cols[index] }
    document.body.style.cursor = 'col-resize'
  }

  useEffect(() => {
    if (!filterOpen) return
    const close = (e: MouseEvent) => {
      if (filterRef.current && !filterRef.current.contains(e.target as Node)) setFilterOpen(false)
    }
    // Escape as well as an outside click. Every extracted popover on this
    // screen already closes on Escape (AvatarMenu, RoomsPopover, CompsPopover,
    // the row and claim menus) and so does the item drawer -- the two written
    // inline here were the exceptions, so the same key worked everywhere
    // except the two controls in the toolbar.
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFilterOpen(false)
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', esc)
    }
  }, [filterOpen])

  /** GET /v1/depreciation-rules is the live taxonomy; do not retype the classes. */
  const rules = useDepreciationRules()

  /**
   * Client proposals waiting on the adjuster.
   *
   * Fetched at the page level rather than inside the panel so the count is
   * visible without opening anything -- a queue nobody can see is the failure
   * this whole surface exists to fix.
   */
  const proposals = useQuery({
    queryKey: ['proposals', claimId],
    queryFn: () => listProposals(claimId),
  })
  const pendingProposals =
    proposals.data?.proposals.filter((p) => p.status === 'pending').length ?? 0

  /**
   * Whether pricing is in flight, in a ref so the rows query (declared above
   * the claim query) can read it without a use-before-declaration. Kept in
   * sync by the effect below rather than being derived twice.
   */
  const pricingRef = useRef(false)
  /* Pages the grid currently holds: the poll above costs one request each. */
  const pagesRef = useRef(1)

  const claim = useQuery({
    queryKey: ['claim', claimId],
    queryFn: () => api.get<ClaimSummary>(`/v1/claims/${encodeURIComponent(claimId)}`),
    retry: retryUnlessMissing,
    /* Poll WHILE pricing is in flight. The worksheet is reachable the moment
       the first line lands, so without this it shows a frozen snapshot: rows
       at 0.00 that never fill in, and a total that never moves, on a claim
       that is in fact still working. */
    refetchInterval: (q) =>
      (q.state.data?.status_counts?.processing ?? 0) > 0 ? 5000 : false,
    refetchIntervalInBackground: false,
  })

  /**
   * HOW MUCH IS STILL COMING.
   *
   * The adjuster lands here mid-run and sees a long tail of 0.00 rows and a
   * total far below what the claim is worth. Nothing on the page said whether
   * those lines were still being priced or had simply failed -- and the
   * difference decides whether they wait or start typing prices in by hand.
   * Worse, the export buttons are live (rule 16, deliberately), so a half-priced
   * claim can leave for a carrier looking finished.
   */
  const counts = claim.data?.status_counts
  const stillPricing = counts?.processing ?? 0
  const pricedSoFar = (counts?.completed ?? 0) + (counts?.needs_manual ?? 0) + (counts?.overridden ?? 0)


  /**
   * One continuous grid, as the design specifies -- no Previous/Next. Pages are
   * pulled behind the scroll (the API caps limit at 100) and the DOM is
   * windowed, so a 2,400-row claim renders ~40 rows at a time.
   */
  const rows = useInfiniteQuery({
    queryKey: ['claim-items', claimId, status],
    /**
     * REFETCH WHILE PRICING IS RUNNING.
     *
     * The price lands on the server line by line, but the grid fetched once on
     * mount — so a row sat blank for minutes while the item drawer, which
     * fetches that item on open, showed the price perfectly well. Same claim,
     * two answers, and the one the adjuster is working in was the stale one.
     *
     * Polling the claim summary alone was not enough: that moved the banner and
     * the totals while every Unit Cost cell stayed empty. The rows are what
     * people read, so the rows have to refresh too.
     *
     * THE INTERVAL SCALES WITH THE CLAIM, because the cost does.
     *
     * This refetches EVERY PAGE LOADED SO FAR -- that is the whole point, the
     * rows are what people read -- so one tick costs one request per loaded
     * page. At a flat ten seconds that is fine on a 400-line claim (4 pages,
     * 24 req/min) and fatal on a big one: hansen-contents reached 2,505 items,
     * 26 pages, **156 requests a minute from this one query**, against a
     * server limit of 120 per 60s. The grid 429'd, and because the whole
     * minute's budget was already spent the single Retry-After retry in
     * api.ts landed inside the same closed window and failed too. The owner
     * saw "Could not load items. HTTP 429" and had to hit Retry two or three
     * times to get the worksheet to open at all.
     *
     * So the clock is derived from the page count against a budget of about
     * 30 requests a minute for this query -- a third of the limit, leaving
     * room for the summary poll, the drawer, and whatever else the adjuster
     * is doing. 4 pages still ticks at 10s; 26 pages ticks at 52s; nothing
     * ticks slower than a minute, because at that point the banner and the
     * totals (which poll on their own cheap single-request clock) are
     * carrying the "still working" signal anyway.
     */
    refetchInterval: () => {
      if (!pricingRef.current) return false
      /* From a ref, not from `q.state` -- reading the query inside the options
         object that declares it makes TypeScript lose the generic and the
         whole file goes `unknown`. Kept current by its own effect below. */
      return Math.min(60_000, Math.max(10_000, pagesRef.current * POLL_MS_PER_PAGE))
    },
    refetchIntervalInBackground: false,
    /**
     * LINE 0001 FIRST, then walk toward the newest -- like a spreadsheet.
     *
     * The route returns NEWEST FIRST and has no order parameter, so offset 0
     * is the END of the worksheet. Fetching it first drew lines 393-492 and
     * then inserted every older page ABOVE the reader: on a 492-line claim the
     * top line stepped 0393 -> 0293 -> 0193 -> 0093 -> 0001 over ~5 s after a
     * reload. Nothing else behaves like that; Excel opens at A1.
     *
     * So the first page is the TAIL of the list (the oldest rows): one tiny
     * `limit=1` probe reads `count`, then the last `PAGE_SIZE` rows are fetched.
     * Each further page steps back toward offset 0, i.e. toward newer lines,
     * which render BELOW what is already on screen. Nothing ever lands above
     * the reader, and the scroll-near-the-bottom fetch now means what it says.
     */
    queryFn: async ({ pageParam }) => {
      const url = (offset: number, limit: number) =>
        `/v1/claim_items?claim_id=${encodeURIComponent(claimId)}&limit=${limit}&offset=${offset}` +
        (status ? `&status=${status}` : '')
      if (pageParam) return api.get<ClaimItemListResponse>(url(pageParam.offset, pageParam.limit))
      const probe = await api.get<ClaimItemListResponse>(url(0, 1))
      return api.get<ClaimItemListResponse>(url(Math.max(0, probe.count - PAGE_SIZE), PAGE_SIZE))
    },
    initialPageParam: null as { offset: number; limit: number } | null,
    getNextPageParam: (last) => {
      if (last.offset <= 0) return undefined
      const offset = Math.max(0, last.offset - PAGE_SIZE)
      return { offset, limit: last.offset - offset }
    },
    /**
     * The PUBLIC sample rides out a backend wobble; a real claim does not.
     *
     * /sample is where every "See a finished claim" lands, and the backend's
     * cold path still 5xxes there in bursts -- sometimes a gateway 502, which
     * carries no CORS headers, so the browser reports it as a CORS failure and
     * fetch rejects with a TypeError rather than an ApiError. Six tries at
     * 1/2/4/8/8/8s covers a ~30s burst; an adjuster's own claim keeps the
     * default three, because there the error state is the honest answer.
     */
    retry: (count, err) => {
      if (err instanceof ApiError && err.isMissing) return false
      const transient = !(err instanceof ApiError) || err.status >= 500
      return count < (isSample && transient ? 6 : 3)
    },
    retryDelay: (count) => Math.min(1000 * 2 ** count, 8000),
  })

  /* The poll above charges one request per loaded page, so it needs the count.
     Its own effect, not folded into the pricing one below: pages grow when the
     adjuster scrolls, which is nothing to do with whether pricing is running. */
  const loadedPages = rows.data?.pages.length ?? 1
  useEffect(() => {
    pagesRef.current = Math.max(1, loadedPages)
  }, [loadedPages])

  const queryClient = useQueryClient()
  /* When the last line lands, pull the rows again -- the grid is a separate
     query and would otherwise keep showing the prices it fetched mid-run. */
  const wasPricing = useRef(false)
  useEffect(() => {
    pricingRef.current = stillPricing > 0
    if (stillPricing > 0) {
      wasPricing.current = true
      return
    }
    if (wasPricing.current) {
      wasPricing.current = false
      void queryClient.invalidateQueries({ queryKey: ['claim-items', claimId] })
    }
  }, [stillPricing, claimId, queryClient])
  /** id -> the single field awaiting the server. Siblings keep their values. */
  const [pending, setPending] = useState<Map<number, string>>(new Map())
  const [notice, setNotice] = useState<string | null>(null)
  const [confirmDel, setConfirmDel] = useState(false)
  const [newRowId, setNewRowId] = useState<number | null>(null)


  /** The dry-run estimate awaiting confirmation. Null = no modal. */
  const [retryPlan, setRetryPlan] = useState<RetryDeferredResponse | null>(null)

  /**
   * Two-step by design. The blast radius is two vendor searches per deferred
   * line -- thousands on a large import -- so the adjuster sees the bill from
   * the server's own dry run before authorising the spend.
   */
  const retryPreview = useMutation({
    mutationFn: () => retryDeferred(claimId, true),
    onSuccess: (plan) => {
      if (plan.eligible === 0) {
        setNotice('Nothing to retry — no lines are waiting on paused pricing.')
        return
      }
      setRetryPlan(plan)
    },
    onError: (error) =>
      setNotice(error instanceof Error ? error.message : 'Could not check deferred lines.'),
  })

  const retryRun = useMutation({
    mutationFn: () => retryDeferred(claimId, false),
    onSuccess: (result) => {
      setRetryPlan(null)
      // The stranded count is now wrong by exactly what we just re-queued.
      queryClient.invalidateQueries({ queryKey: ['deferred'] })
      setNotice(
        `Re-queued ${fmtInt(result.enqueued)} line${result.enqueued === 1 ? '' : 's'}` +
          (result.skipped ? ` · ${fmtInt(result.skipped)} skipped` : '') +
          '. Prices land as the engine works through them.',
      )
      refresh()
    },
    onError: (error) => {
      setRetryPlan(null)
      setNotice(error instanceof Error ? error.message : 'Retry failed.')
    },
  })

  // Toasts are transient: they carry failures, never confirmations.
  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(null), 6000)
    return () => clearTimeout(t)
  }, [notice])

  const markPending = (id: number, field: string | null) =>
    setPending((prev) => {
      const next = new Map(prev)
      if (field) next.set(id, field)
      else next.delete(id)
      return next
    })

  /**
   * Full refetch. Only for edits that change the ROW SET (add, delete) --
   * invalidating an infinite query refetches every page it holds, which on a
   * 2,400-row claim is 25 requests.
   */
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['claim-items', claimId] })
    void queryClient.invalidateQueries({ queryKey: ['claim', claimId] })
    /*
     * ⛔ AND THE FLAT CACHE, which is a DIFFERENT key.
     *
     * The grid pages under ['claim-items', id, status]; Export, Overview,
     * Photos and Recovery all read the whole claim under
     * ['claim-items-flat', id]. Invalidating only the grid's key left those
     * four holding rows from before the edit — so fixing the last line with no
     * content class and walking back to Export still showed "1 without a
     * content class", off a cache nothing had told to move.
     */
    void queryClient.invalidateQueries({ queryKey: ['claim-items-flat', claimId] })
  }

  /**
   * A single-row edit re-reads ONE row and splices it into the cached pages.
   * The contract says the tax-inclusive columns "follow on the next read", so a
   * read is required -- but it is one request, not one per loaded page. This is
   * what made a class change take seconds.
   */
  /**
   * Apply the claim totals the write just returned. The totals bar updates in
   * the SAME tick as the cell -- no second request, no debounce. Null means the
   * rollup could not be read, in which case the previous totals stand rather
   * than blanking.
   */
  const applyTotals = (totals: ClaimTotals | null | undefined) => {
    if (!totals) return
    queryClient.setQueryData<ClaimSummary>(
      ['claim', claimId],
      (prev) => prev && { ...prev, ...totals },
    )
  }

  /** Merge a partial row into the cached pages without a network call. */
  /**
   * The same splice across MANY rows, in one pass over each cache.
   *
   * Filing a selection into a room used to call `refresh()`, which
   * invalidates the paged grid AND the flat list the other four screens read
   * — on a 492-line claim that is about ten requests, and the owner watched
   * "Kitchen" take over ten seconds to appear on rows the server had already
   * updated.
   *
   * ⛔ SAFE HERE, AND ONLY HERE, because filing touches no server-owned
   * money. `assign-room` writes `room_id` and `room_area` and nothing else:
   * no price, no tax, no depreciation. We know both values before the call
   * returns, so there is nothing to wait for and nothing to guess. An edit
   * that moves money still re-reads — see the override path, which does not
   * use this.
   */
  const patchRowsInCache = (ids: readonly number[], patch: Partial<ClaimItem>) => {
    const want = new Set(ids)
    queryClient.setQueryData<InfiniteData<ClaimItemListResponse>>(
      ['claim-items', claimId, status],
      (prev) =>
        prev && {
          ...prev,
          pages: prev.pages.map((page) => ({
            ...page,
            items: page.items.map((row) => (want.has(row.id) ? { ...row, ...patch } : row)),
          })),
        },
    )
    queryClient.setQueryData<ClaimItemListResponse>(
      ['claim-items-flat', claimId],
      (prev) =>
        prev && {
          ...prev,
          items: prev.items.map((row) => (want.has(row.id) ? { ...row, ...patch } : row)),
        },
    )
  }

  /**
   * Take rows OUT of both caches.
   *
   * Exact rather than optimistic, because of rule 22b: a delete leaves a GAP
   * in the line numbers and never renumbers what is left — an export already
   * sent to a carrier cites those numbers. So there is nothing to recompute
   * and nothing to guess; the rows that remain are the rows that remained.
   *
   * `count` is the claim total carried on every page, so it moves on all of
   * them — the lesson from the Add-item splice, which bumped one page and
   * made the footer report a mismatch against page zero.
   */
  const dropRowsFromCache = (ids: readonly number[]) => {
    const gone = new Set(ids)
    queryClient.setQueryData<InfiniteData<ClaimItemListResponse>>(
      ['claim-items', claimId, status],
      (prev) => {
        if (!prev) return prev
        let removed = 0
        const pages = prev.pages.map((page) => {
          const kept = page.items.filter((row) => !gone.has(row.id))
          removed += page.items.length - kept.length
          return { ...page, items: kept }
        })
        return { ...prev, pages: pages.map((page) => ({ ...page, count: page.count - removed })) }
      },
    )
    queryClient.setQueryData<ClaimItemListResponse>(['claim-items-flat', claimId], (prev) => {
      if (!prev) return prev
      const kept = prev.items.filter((row) => !gone.has(row.id))
      return { ...prev, items: kept, count: prev.count - (prev.items.length - kept.length) }
    })
  }

  /**
   * After a write, ASK THE SERVER WHAT THE ROW IS NOW.
   *
   * ⛔ THE RULE THIS REPLACES was "copy the fields the response mentions",
   * and it failed three times in three days — each looking like a different
   * bug, all of them the same mistake: guessing which fields moved.
   *
   *   - The amber coverage-cap tint survived a class change, because
   *     `special_limits` is derived from the class and is not in `applied`.
   *   - A line labelled "Garage" was not IN Garage, because typing a
   *     Room/Area now creates the room and sets `room_id` server-side, and
   *     that is not in `applied` either.
   *   - A reclassified collectible was shaded amber on item 9553, from the
   *     same family of guesswork one layer down.
   *
   * A write can change more than it was asked to: the engine recomputes a
   * rate, re-evaluates `manual_reason`, files a room, clears a flag. The
   * response carries SOME of that. Rather than enumerate which — a list that
   * is wrong the moment the backend adds a field — this re-reads the row and
   * lets every value the server returns win.
   *
   * Merged over the cached row, not swapped for it: a merge cannot drop a
   * field the detail endpoint happens not to return, and the server still
   * wins on everything it does.
   *
   * Cost is ONE small GET per edit — a row, never the claim. It runs AFTER
   * the optimistic splice, so the cell still answers instantly and this only
   * corrects what the response could not say. Failure is not fatal: the
   * splice stands and the next full read settles it.
   */
  const rereadRow = (id: number) => {
    void api
      .get<ClaimItem>(`/v1/claim_items/${id}`)
      .then((fresh) => patchRowInCache(id, fresh))
      .catch(() => {
        /* The write landed; only our copy of it is behind. */
      })
  }

  const patchRowInCache = (id: number, patch: Partial<ClaimItem>) => {
    queryClient.setQueryData<InfiniteData<ClaimItemListResponse>>(
      ['claim-items', claimId, status],
      (prev) =>
        prev && {
          ...prev,
          pages: prev.pages.map((page) => ({
            ...page,
            items: page.items.map((row) => (row.id === id ? { ...row, ...patch } : row)),
          })),
        },
    )
    /*
     * The same row in the FLAT cache the other four screens read. A splice
     * that updates only the grid is why a corrected line could still be
     * counted on the Export tab: the edit never reached the list that tab
     * reads, and nothing invalidated it either.
     *
     * Patched rather than invalidated because this path exists to avoid a
     * refetch -- re-reading 263 rows to change one field is what made a class
     * change take seconds.
     */
    queryClient.setQueryData<ClaimItemListResponse>(
      ['claim-items-flat', claimId],
      (prev) =>
        prev && {
          ...prev,
          items: prev.items.map((row) => (row.id === id ? { ...row, ...patch } : row)),
        },
    )
  }

  /**
   * Money and depreciation are server-owned: we send the edit, then re-read.
   * The four returned totals are applied verbatim -- no client arithmetic.
   */
  const override = useMutation({
    // The row and the claim's tax rate are passed for the SAMPLE claim only:
    // signed out it cannot write, so the edit is priced by the server's
    // stateless preview instead. overrideItem ignores both on a real claim.
    mutationFn: ({ id, body }: { id: number; body: OverrideBody }) =>
      overrideItem(id, body, visible.find((r) => r.id === id), claim.data?.tax_rate),
    onMutate: ({ id, body }) => markPending(id, Object.keys(body)[0] ?? 'rcv'),
    onError: (error, { id }) => {
      markPending(id, null)
      setNotice(error instanceof Error ? error.message : 'That edit was rejected.')
    },
    onSuccess: (data, { id }) => {
      markPending(id, null)
      /**
       * ONE round trip. `applied` carries the stored fields (class, rate,
       * manual_reason) and the response now carries the tax-inclusive block
       * the worksheet renders, so there is nothing left to re-read. The
       * backend pins the two together in a test -- if they diverged the grid
       * would flicker between two answers.
       */
      patchRowInCache(id, { ...data.applied, ...moneyFrom(data) })
      applyTotals(data.claim_totals)

      /* An override routes through the engine, so the row can come back
         with a rate, a basis, a manual_reason or a coverage-cap flag that
         `applied` never mentioned. Not enumerated — re-read. */
      rereadRow(id)
    },
  })

  /** Descriptive edits do not touch valuation and do not mark the row overridden. */
  const editLine = useMutation({
    mutationFn: ({ id, body }: { id: number; body: Record<string, string | null> }) =>
      editDisplayLine(id, body),
    onSuccess: (result, { id, body }) => {
      patchRowInCache(id, { ...(result.applied as Partial<ClaimItem>), ...moneyFrom(result) })
      applyTotals(result.claim_totals)
      /* The row itself: a Room/Area write also files the line and may
         restore the room's own casing, and none of that is in `applied`. */
      rereadRow(id)
      /* And the rooms LIST, which the row re-read cannot cover: typing a
         Room/Area the claim has no room for CREATES that room server-side
         (backend 60e6ca9 — the text and the room are one thing), so "File in
         room…" kept the old list until a reload. */
      if ('room_area' in body) {
        void queryClient.invalidateQueries({ queryKey: ['rooms', claimId] })
      }
    },
    onError: (error) =>
      setNotice(error instanceof Error ? error.message : 'That edit was rejected.'),
  })

  const [shareOpen, setShareOpen] = useState(false)
  const [proposalsOpen, setProposalsOpen] = useState(false)
  const [pairing, setPairing] = useState(false)

  const addItem = useMutation({
    /**
     * bulk requires a 2-300 char description, so a genuinely BLANK line takes
     * two steps: create, then clear the placeholder through the descriptive
     * PATCH (null clears it). Otherwise every added row reads "New item" and
     * turns up in search.
     */
    // items/bulk accepts a blank description with price:false (9dce2c1), so
    // this is one call -- no create-then-clear, and no "New item" flash.
    mutationFn: () => createBlankRow(claimId),
    onSuccess: async (created) => {
      const id = created.item_ids?.[0]
      if (id !== undefined) setNewRowId(id)
      /*
       * ⛔ READ ONE ROW, NOT THE WHOLE CLAIM.
       *
       * This used to AWAIT a full invalidation of the paged grid before the
       * new line appeared — on a 492-line claim that is five sequential page
       * fetches, and the owner waited about ten seconds to type into a blank
       * row the server had already created.
       *
       * The create returns only an id, so the row itself still has to come
       * from somewhere; one GET is the cheapest honest source and it keeps
       * the server as the author of `line_no`, which the client must never
       * invent (rule 22b: numbers are never reused and never renumbered).
       *
       * Appended to the LAST page because a new line takes the highest
       * number. Both caches, so the Export tab's counts include it — that
       * one was not even invalidated here before.
       */
      if (id !== undefined) {
        try {
          const row = await api.get<ClaimItem>(`/v1/claim_items/${id}`)
          /*
           * ⛔ `count` IS THE CLAIM TOTAL, REPEATED ON EVERY PAGE — not the
           * length of the page carrying it. Bumping it on the last page only
           * left the pages disagreeing, and `total` reads page ZERO, so the
           * footer immediately said "count mismatch: API reports 1,067, grid
           * holds 1,068" on a claim where nothing was wrong but this splice.
           *
           * The ROW goes on the last page (it has the highest line number);
           * the COUNT moves on all of them.
           */
          queryClient.setQueryData<InfiniteData<ClaimItemListResponse>>(
            ['claim-items', claimId, status],
            (prev) =>
              prev && {
                ...prev,
                pages: prev.pages.map((page, i) => ({
                  ...page,
                  count: page.count + 1,
                  items: i === prev.pages.length - 1 ? [...page.items, row] : page.items,
                })),
              },
          )
          queryClient.setQueryData<ClaimItemListResponse>(
            ['claim-items-flat', claimId],
            (prev) => prev && { ...prev, items: [...prev.items, row], count: prev.count + 1 },
          )
        } catch {
          /* The row exists on the server either way; fall back to a re-read
             rather than leaving the grid without it. */
          await queryClient.invalidateQueries({ queryKey: ['claim-items', claimId] })
          void queryClient.invalidateQueries({ queryKey: ['claim-items-flat', claimId] })
        }
      }
      void queryClient.invalidateQueries({ queryKey: ['claim', claimId] })
      if (id === undefined) return
      // Rows sort by id, so the new line is last: scroll it in and focus its
      // Description cell so the adjuster can just start typing.
      requestAnimationFrame(() => {
        const el = document.querySelector<HTMLElement>(`[data-row-id="${id}"]`)
        el?.scrollIntoView({ block: 'center' })
        el?.querySelector<HTMLInputElement>('input[data-ws-cell]')?.focus()
      })
    },
    onError: (error) =>
      setNotice(error instanceof Error ? error.message : 'Could not add a row.'),
  })

  /**
   * The proof URL gets its own mutation so its outcome is reported. A silent
   * save is unfalsifiable: this states plainly whether the write landed, and
   * echoes what the server said it applied.
   */
  const saveSource = useMutation({
    mutationFn: ({ id, url }: { id: number; url: string | null }) =>
      editDisplayLine(id, { manual_source_url: url }),
    onSuccess: (result, { id, url }) => {
      const applied = (result?.applied ?? {}) as Record<string, unknown>
      // A successful inline save is NOT announced -- the persisted value is the
      // confirmation. Only the contract anomaly is worth interrupting for.
      if (url && !applied.manual_source_url) {
        setNotice(
          `Saved, but the server did not echo manual_source_url (applied: ${Object.keys(applied).join(', ') || 'nothing'}).`,
        )
      }
      patchRowInCache(id, {
        ...(result.applied as Partial<ClaimItem>),
        ...moneyFrom(result as MoneyBlock),
      })
      applyTotals((result as MoneyBlock).claim_totals)
    },
    onError: (error) =>
      setNotice(
        error instanceof ApiError
          ? `Could not save the source link — HTTP ${error.status}: ${error.message422}`
          : 'Could not save the source link.',
      ),
  })

  const recategorize = useMutation({
    mutationFn: ({ ids, category }: { ids: number[]; category: string }) =>
      bulkSetCategory(ids, category),
    onSuccess: (result) => {
      setSelected(new Set())
      setNotice(
        `Re-classified to ${result.category}${result.repriced ? ` · ${result.repriced} repriced` : ''}.`,
      )
      refresh()
    },
    onError: (error) =>
      setNotice(error instanceof Error ? error.message : 'Re-classify failed.'),
  })

  /**
   * File the selected lines in a room.
   *
   * TWO writes, because the API splits what the adjuster thinks of as one act:
   * `assign-room` sets `room_id` (filtering and rollups) and touches nothing
   * else, while the EXPORT prints `room_area` -- the free text. Assigning
   * without the second half would let someone file all 52 lines and hand the
   * carrier a schedule with a blank Room/Area column. See ask 28.
   */
  /**
   * Filing lines in a room is ONE write again.
   *
   * It used to be two: `assign-room` set the room, then one PATCH PER LINE set
   * the `room_area` TEXT the export prints. On a 263-row claim that was 263
   * follow-up requests in about twenty seconds, and on 2026-10-13 it stopped
   * at 112 of them — leaving every line filed but 151 of them exporting no
   * room at all. The failure was invisible until the export printed.
   *
   * Since 2026-10-22 the route writes the room's name into `room_area` in the
   * same statement, so the loop is deleted rather than made more careful. The
   * partial-failure reporting that went with it is deleted too: one call that
   * is all-or-nothing cannot land half way.
   *
   * Unassigning leaves `room_area` as it was, server-side — taking a line out
   * of a room does not erase the text someone typed, and `assignPlan` already
   * sends no text on that path.
   */
  const fileInRoom = useMutation({
    mutationFn: async ({ ids, roomId }: { ids: number[]; roomId: number | null }) => {
      const chosen = items.filter((i) => ids.includes(i.id))
      const room = roomId == null ? null : (rooms.data?.rooms ?? []).find((r) => r.id === roomId)
      const plan = assignPlan(chosen, room ?? null)
      await assignRoom(plan.itemIds, plan.roomId)
      return { plan, name: room?.name ?? null }
    },
    onSuccess: ({ plan, name }) => {
      setSelected(new Set())
      setNotice(assignSummary(plan, name))
      /* The room LIST changes (its counts), so that one is re-read. The rows
         are spliced rather than refetched: see patchRowsInCache for why that
         is safe on this edit and not on a priced one. */
      void queryClient.invalidateQueries({ queryKey: ['rooms', claimId] })
      patchRowsInCache(plan.itemIds, {
        room_id: plan.roomId,
        /* Unassigning leaves the TEXT alone, server-side and here: taking a
           line out of a room does not erase what someone typed. */
        ...(plan.roomId === null ? {} : { room_area: name }),
      })
    },
    onError: (error) =>
      setNotice(
        error instanceof ApiError
          ? `Those lines were not filed (HTTP ${error.status}${
              typeof error.detail === 'string' ? ` — ${error.detail}` : ''
            }). Nothing was changed.`
          : 'Those lines were not filed. Nothing was changed.',
      ),
  })

  const removeRows = useMutation({
    mutationFn: async (ids: number[]) => ({ result: await deleteItems(ids), ids }),
    onSuccess: ({ result, ids }) => {
      setSelected(new Set())
      // No photo is ever deleted -- say so rather than leaving them to guess.
      setNotice(
        `Deleted ${result.deleted} row${result.deleted === 1 ? '' : 's'}` +
          (result.photos_detached ? ` · ${result.photos_detached} photos kept` : ''),
      )
      /*
       * The rows go from the cache; only the CLAIM is re-read, for its
       * totals, which are the server's. Deleting three rows used to
       * invalidate both full-claim caches — twenty-two sequential page
       * fetches on a 1,068-line claim, and the owner watched three rows take
       * fifteen seconds to disappear.
       */
      dropRowsFromCache(ids)
      void queryClient.invalidateQueries({ queryKey: ['claim', claimId] })
      void queryClient.invalidateQueries({ queryKey: ['rooms', claimId] })
    },
    onError: (error) =>
      setNotice(error instanceof Error ? error.message : 'Delete failed.'),
  })

  /**
   * Numbered ONCE here, over the complete set, before filtering, grouping or
   * windowing. Every downstream view slices rows that already carry lineNo, so
   * a row's number can never depend on scroll position or on which filter is
   * active. See lib/rows.ts.
   */
  // De-duplicated by id: pages are offsets into a newest-first list, so a line
  // added mid-walk shifts the next page by one and repeats a row we hold.
  const items = useMemo(() => {
    const byId = new Map<number, ClaimItem>()
    for (const page of rows.data?.pages ?? []) for (const it of page.items) byId.set(it.id, it)
    return numberRows([...byId.values()])
  }, [rows.data])



  const visible = useMemo(() => {
    const term = search.trim().toLowerCase()
    let out = items
    if (roomFilter === 'none') out = out.filter((item) => item.room_id == null)
    else if (roomFilter != null) out = out.filter((item) => item.room_id === roomFilter)
    if (review) out = out.filter((item) => matchesReview(item, review))
    if (!term) return out
    return out.filter((item) =>
      [item.description, item.make_mfr, item.category, item.model_number, item.room_area]
        .filter(Boolean)
        .some((field) => String(field).toLowerCase().includes(term)),
    )
  }, [items, search, roomFilter, review])

  /** Group headers aggregate the rows' own flags -- never re-derived from cat. */
  const groups = useMemo(() => {
    if (!groupBy) return null
    const map = new Map<string, NumberedItem[]>()
    for (const item of visible) {
      const key = item.category ?? 'Unclassified'
      const bucket = map.get(key)
      if (bucket) bucket.push(item)
      else map.set(key, [item])
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }, [groupBy, visible])

  const total = rows.data?.pages[0]?.count ?? 0

  /**
   * Photos uploaded but never processed. With nothing on the worksheet yet,
   * the claim OPENS straight into Group & stage -- a blank worksheet is not
   * where that work continues (owner, 2026-09-19). With lines already here,
   * an alert says photos are waiting and links back.
   *
   * ONCE PER CLAIM PER TAB, and that is the whole point of the ref.
   *
   * It used to fire on every render of a claim with no items, which turned a
   * helpful first-open into a cage: delete the last line and the worksheet
   * became unreachable, because every attempt to open it bounced straight
   * back to staging. The owner hit it by uploading receipts, deleting the
   * lines when they did not come out right, and being thrown into Group &
   * stage -- a surface that had nothing to show him and could not finish.
   *
   * Opening into staging is an answer to "where was I", so it is worth
   * exactly one redirect. After that the adjuster has said where they want
   * to be by navigating here, and we do not argue.
   */
  const navigate = useNavigate()
  const staged = usePendingStaging(claimId, !isSample)
  const nothingProcessed = claim.data?.item_count === 0
  const bounced = useRef<string | null>(null)
  useEffect(() => {
    // `loaded` matters: acting on an empty cache would redirect on a guess.
    if (!staged.loaded || bounced.current === claimId) return
    if (staged.waiting > 0 && nothingProcessed) {
      bounced.current = claimId
      navigate(`/claims/${encodeURIComponent(claimId)}/staging`, { replace: true })
    }
  }, [staged.loaded, staged.waiting, nothingProcessed, claimId, navigate])
  const filterCount = (status ? 1 : 0) + (review ? 1 : 0)
  /** How many rows are waiting on a description, for the filter's own label.
   *  NOT `undescribed` -- that name is already an import from deferred-rules. */
  const blankDescCount = useMemo(
    () => items.filter((i) => !(i.description ?? '').trim()).length,
    [items],
  )

  const toggle = (id: number) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const allShown = visible.length > 0 && visible.every((item) => selected.has(item.id))
  const toggleAll = () =>
    setSelected(allShown ? new Set() : new Set(visible.map((item) => item.id)))

  /**
   * Capacity-deferred rows. The prototype spec names a bulk
   * POST /v1/claim_items/retry-deferred, but the live API has no such route --
   * the documented retry path is per-row reprice, which shares the /process
   * 30/min limit. So this sequences, and stops cleanly on a 429.
   */
  const deferred = items.filter(
    (item) =>
      item.status === 'needs_manual' &&
      item.manual_reason &&
      CAPACITY_REASONS.has(item.manual_reason) &&
      (item.query ?? '').length >= 3,
  )

  /**
   * The same lines, counted by the SERVER (GET /v1/deferred, backend 177d9d9)
   * -- and this is the authority, for two reasons the local filter cannot fix:
   * the worksheet holds one page of rows at a time, so a stranded line on page
   * four is invisible to it, and the endpoint reports exactly the set the
   * retry button re-runs.
   *
   * It also carries live pricing in the same payload, which is what turns the
   * button from a guess into an answer: while pricing is paused a retry just
   * defers them again. The counts underneath stay per reason -- they clear on
   * different clocks and a single number would promise the wrong one.
   *
   * Authenticated, so it is off on the public sample; the local count still
   * draws the bar there, and whenever the read fails.
   */
  const deferredReport = useDeferred(!isSample)
  const stranded = deferredFor(deferredReport.data, claimId)
  const strandedLines = reasonLines(stranded?.counts)
  const strandedTotal = stranded ? retryable(stranded) : deferred.length
  const retryAsk = retryCall(pricingState(deferredReport.data), strandedTotal)
  /** Rows no retry can price: they need a description typed first. */
  const toDescribe = describeLine(stranded ? undescribed(stranded) : 0)

  const saving =
    override.isPending || editLine.isPending || addItem.isPending || removeRows.isPending

  const countCheck = rowInvariant(items, total)

  /**
   * Do the rows and the totals bar agree? They come from different endpoints
   * and drifted silently for ten minutes once, with prices in the grid and a
   * total that had not moved. This answers yes/no and NEVER prints a figure of
   * its own -- the money chain stays server-owned.
   */
  const totalsCheck = checkTotals({
    loadedRowTotals: items.map((i) => i.rcv_total_incl ?? 0),
    claimTotal: claim.data?.total_rcv,
    hasMore: Boolean(rows.hasNextPage),
    processing: stillPricing,
    /* Nothing in flight, including the refetch-on-mount: cached rows and a
       cached total from different moments disagree until both land. */
    settled: !rows.isFetching && !claim.isFetching,
  })

  useEffect(() => {
    if (!rows.hasNextPage && !countCheck.ok) {
      console.warn('[worksheet] row count invariant failed', countCheck)
    }
  }, [countCheck, rows.hasNextPage])

  const rowH = ROW_H[density]

  /**
   * `?item=` LANDS ON A ROW -- by INDEX, not by querySelector.
   *
   * The Photos tab has linked here with this param for a while and the page
   * never read it, so "Open line 0045" dropped you at the top of the worksheet
   * to go hunting. The first fix looked the row up in the DOM and called
   * scrollIntoView, which is wrong on a VIRTUALISED grid: a row outside the
   * rendered window does not exist to query, so the landing only worked when
   * the row happened to already be on screen -- and while the remaining pages
   * were still arriving it produced a visible scroll to the wrong place first,
   * then a correction. The owner saw exactly that.
   *
   * Setting scrollTop from the row's index works whether or not the row is
   * rendered: the window follows the scroll position, so the row is drawn
   * because we scrolled there, not the other way round.
   *
   * Waits for EVERY page, because an index into a half-loaded list points at
   * the wrong row. Still true since 5939b3d made the client fetch the oldest
   * page first: the grid now opens on line 0001, but a partially loaded list
   * is still short at the END, so an index near the bottom lands nowhere.
   */
  const [params] = useSearchParams()
  const wantedItem = Number(params.get('item')) || null
  const landed = useRef<number | null>(null)
  useEffect(() => {
    if (!wantedItem || landed.current === wantedItem) return
    if (rows.hasNextPage || rows.isFetchingNextPage) return
    const idx = visible.findIndex((r) => r.id === wantedItem)
    if (idx < 0) return
    landed.current = wantedItem
    const el = scrollRef.current
    if (!el) return
    // Centre it, clamped by the browser to the scrollable range.
    const top = Math.max(0, idx * rowH - el.clientHeight / 2 + rowH / 2)
    el.scrollTop = top
    setScrollTop(top)
    // Focus once the window has drawn the row at that position.
    requestAnimationFrame(() => {
      document
        .querySelector<HTMLElement>(`[data-row-id="${wantedItem}"]`)
        ?.querySelector<HTMLInputElement>('input[data-ws-cell]')
        ?.focus()
    })
  }, [wantedItem, visible, rowH, rows.hasNextPage, rows.isFetchingNextPage])


  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const measure = () => {
      setViewportH(el.clientHeight)
      setSbw(el.offsetWidth - el.clientWidth)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [rows.data])

  /**
   * PULL EVERY PAGE, without waiting for a scroll.
   *
   * `/v1/claim_items` returns NEWEST FIRST (`order("created_at", desc=True)`)
   * and `numberRows` sorts ascending for display. So page one is the newest
   * 100 rows, which on a 161-line claim are lines 62-161: the worksheet opened
   * with 0061 at the top and NOTHING ABOVE IT. Lines 1-60 sat on page two,
   * which only loaded on scrolling DOWN -- and an adjuster looking for line 1
   * scrolls up, where there is nothing to trigger.
   *
   * Infinite scroll assumes the first page is the start of the list. The
   * query above now makes that true -- it fetches the oldest page first and
   * walks toward the newest (2026-11-22) -- and the rest is still pulled
   * immediately in the background so the whole claim is in hand for search,
   * filters and totals. New pages only ever append BELOW the reader.
   *
   * The scroll trigger below stays as the backstop for very long claims, where
   * these fetches are still arriving while someone is already reading.
   */
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = rows
  const pagesLoaded = rows.data?.pages.length ?? 0
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage()
    // `pagesLoaded` is what re-runs this after each page lands, walking the
    // claim to the end one request at a time.
  }, [hasNextPage, isFetchingNextPage, fetchNextPage, pagesLoaded])

  const onScroll = (e: React.UIEvent<HTMLElement>) => {
    const el = e.currentTarget
    setScrollTop(el.scrollTop)
    // Pull the next page well before the adjuster reaches the bottom.
    if (
      el.scrollHeight - el.scrollTop - el.clientHeight < rowH * 20 &&
      rows.hasNextPage &&
      !rows.isFetchingNextPage
    ) {
      void rows.fetchNextPage()
    }
  }

  // Grouped view is a review mode over a filtered set, so it renders whole.
  const windowed = groups === null
  /** More pages are coming, whether or not one is in flight this instant. */
  const loadingRest = rows.hasNextPage || rows.isFetchingNextPage

  const win = windowRange(scrollTop, viewportH, rowH, visible.length, OVERSCAN)
  const startIdx = windowed ? win.startIdx : 0
  const endIdx = windowed ? win.endIdx : visible.length
  const padTop = windowed ? win.padTop : 0
  const padBottom = windowed ? win.padBottom : 0

  // After every hook: an early return above one would change the hook order.
  if (claim.error instanceof ApiError && claim.error.isMissing) {
    return <ClaimMissing claimId={claimId} />
  }

  return (
    <div className="k-shell">
      <AppHeader
        actions={
          <>
            <Link
              className="k-btn k-btn--ghost"
              to={`/claims/${encodeURIComponent(claimId)}/add-photos`}
              title="More photos for this claim — they become new line items"
            >
              <Icon d={I.plus} size={12} /> Add photos
            </Link>
            {/* Same control as the overview's (§5e) -- the worksheet is where
                the adjuster is working, so it lives here too. */}
            {/*
              * THE SAME WAYS IN AS THE OVERVIEW HAS.
              *
              * From phone and Import a list were on the overview only, so an
              * adjuster working the worksheet — which is where they are — had
              * to click back a tab to reach either. Owner, 2026-12-03: "there
              * is no reason to have all the buttons on overview but not on
              * the worksheet... what is the point of removing them from
              * worksheet and having someone click back to overview."
              *
              * Kept in the overview's order so the two headers read the same.
              */}
            <button
              type="button"
              className="k-btn k-btn--ghost"
              onClick={() => setPairing(true)}
              title="Shoot more evidence with your phone — pairs to this claim only"
            >
              <Icon d={I.camera} size={12} /> From phone
            </button>
            <Link
              className="k-btn k-btn--ghost"
              to={`/claims/${encodeURIComponent(claimId)}/import`}
              title="A written inventory you already have — PDF, CSV or Excel"
            >
              <Icon d={I.file} size={12} /> Import a list
            </Link>
            <Link
              className="k-btn k-btn--ghost"
              to={`/claims/${encodeURIComponent(claimId)}/receipts`}
              title="Turn the insured's purchase receipts into lines — for items that are gone"
            >
              <Icon d={I.receipt} size={12} /> Add receipts
            </Link>
            {/* Only when there IS something waiting: a permanent zero-badge
                teaches people to ignore the control. */}
            {pendingProposals > 0 ? (
              <button
                type="button"
                className="k-btn k-btn--ghost"
                onClick={() => setProposalsOpen(true)}
                title="Items your client proposed, waiting on you"
              >
                <Icon d={I.plus} size={12} /> Client items
                <span className="k-claim-tab-n" style={{ marginLeft: 6 }}>
                  {pendingProposals}
                </span>
              </button>
            ) : null}
            <button
              type="button"
              className="k-btn k-btn--ghost"
              onClick={() => setShareOpen(true)}
              title="Send the client a read-only link"
            >
              <Icon d={I.link} size={12} /> Share
            </button>
            {/* One export path. This button used to download the .xlsx on the
                spot while the Export TAB offered formats, photo packets and
                per-claim options -- two different answers to the same word
                (owner, 2026-09-19). */}
            <Link className="k-btn" to={`/claims/${encodeURIComponent(claimId)}/export`}>
              <Icon d={I.download} size={12} /> Export
            </Link>
            {/* Finishing a claim happens while looking at it, not on the walk
                back to the dashboard. */}
            {claim.data ? <ClaimStateMenu claim={claim.data} onNotice={setNotice} /> : null}
          </>
        }
      />

      {pairing ? <PairPhoneModal claimId={claimId} onClose={() => setPairing(false)} /> : null}

      <ClaimTabs
        active="Worksheet"
        claimId={claimId}
        itemCount={claim.data?.item_count}
        photoCount={claim.data?.photo_count}
      />

      <section className="k-claim-hd">
        <div>
          <Link to="/claims" className="k-crumb">
            <Icon d={I.chevleft} size={13} /> My claims
          </Link>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <h1 className="k-claim-h1">{claim.data?.name ?? claimId}</h1>
            {claim.data ? <ClaimStatusChip status={claim.data.status} /> : null}
          </div>
          <div className="k-claim-facts">
            <span>
              <strong>Claim</strong> · <span className="k-mono">{claimId}</span>
            </span>
            <span>
              <strong>DOL</strong> · {fmtDate(claim.data?.date_of_loss)}
            </span>
            <span>
              <strong>Loss address</strong> · {claim.data?.loss_address || '—'}
            </span>
            <span>
              <strong>Tax</strong> ·{' '}
              {claim.data?.tax_rate == null ? '—' : fmtPct(claim.data.tax_rate)}
            </span>
            <span>
              <strong>Carrier</strong> · {claim.data?.carrier || '—'}
            </span>
          </div>
        </div>

        {/*
          * Still pricing. Not dismissible: the thing it is warning about --
          * a total that is not the claim's total yet -- is still true after
          * you close it, and the export buttons beside it stay live.
          */}
        {/*
          * A HANDFUL OF LINES IN FLIGHT ON A BUILT CLAIM IS A RE-PRICE, not a
          * half-built inventory, and must not be dressed as one. Editing a
          * query and pressing Re-price put ONE line back into `processing` and
          * raised "Kevin is still pricing — 1 of 158 lines to go", which told
          * the adjuster their finished claim was a snapshot of unfinished work.
          *
          * Nothing in the payload says who started a run, so this reads the
          * shape instead: a few lines moving while the rest are already priced
          * is a re-price. Anything larger is a run.
          */}
        {stillPricing > 0 && stillPricing <= 3 && pricedSoFar > 0 ? (
          <Alert
            tone="info"
            title={`Re-pricing ${fmtInt(stillPricing)} ${stillPricing === 1 ? 'line' : 'lines'}…`}
          >
            Its comps, RCV and ACV update when Kevin finishes. The rest of the claim is unaffected.
          </Alert>
        ) : stillPricing > 0 ? (
          <Alert
            tone="info"
            title={`Kevin is still pricing — ${fmtInt(stillPricing)} of ${fmtInt(stillPricing + pricedSoFar)} lines to go`}
            action={
              <Link
                className="k-btn k-btn--sm k-btn--ghost"
                to={`/claims/${encodeURIComponent(claimId)}/processing`}
              >
                Watch progress →
              </Link>
            }
          >
            Rows reading <strong>0.00</strong> have not been priced yet, and the totals below will
            keep rising until this finishes. Nothing is wrong with them — but an export taken now
            is a snapshot of a half-built inventory.
          </Alert>
        ) : null}

        {/*
          * The rows and the totals disagree by more than rounding. Says which
          * is which and offers the one action that settles it -- deliberately
          * no number, because quoting our own sum here would be the frontend
          * contradicting the server about money.
          */}
        {totalsCheck.state === 'stale' ? (
          <Alert
            tone="wait"
            title="The totals below are behind the lines above"
            action={
              <button
                type="button"
                className="k-btn k-btn--sm k-btn--ghost"
                disabled={rows.isFetching || claim.isFetching}
                onClick={() => {
                  void queryClient.invalidateQueries({ queryKey: ['claim-items', claimId] })
                  void queryClient.invalidateQueries({ queryKey: ['claim', claimId] })
                }}
              >
                Refresh
              </button>
            }
          >
            The line prices and the claim totals are read separately, and right now they do not
            agree. Trust the lines. If refreshing does not settle it, the totals are stale on the
            server and the export would carry the same figure — tell us before sending it.
          </Alert>
        ) : null}

        {/* Claim-level totals are the server's rollups, read verbatim. */}
        <div className="k-totals">
          <div>
            <div className="k-tot-l">Items</div>
            <div className="k-tot-v">{fmtInt(claim.data?.item_count)}</div>
          </div>
          <div>
            <div className="k-tot-l">RCV</div>
            <div className="k-tot-v">{fmtUSD(claim.data?.total_rcv)}</div>
          </div>
          <div>
            <div className="k-tot-l">Depreciation</div>
            {/* Read verbatim -- the last client-side money restatement is gone. */}
            <div className="k-tot-v" style={{ color: 'var(--k-fg-3)' }}>
              {fmtUSD(claim.data?.total_depreciation)}
            </div>
          </div>
          <div>
            <div className="k-tot-l">Tax</div>
            <div className="k-tot-v" style={{ color: 'var(--k-fg-3)' }}>
              {fmtUSD(claim.data?.total_tax)}
            </div>
          </div>
          <div>
            <div className="k-tot-l" style={{ color: 'var(--k-accent)' }}>
              ACV total
            </div>
            <div className="k-tot-v" style={{ color: 'var(--k-accent)' }}>
              {fmtUSD(claim.data?.total_acv)}
            </div>
          </div>
        </div>
      </section>

      <section className="k-toolbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <div className="k-search">
            <Icon d={I.search} size={12} />
            <input
              placeholder={`Search ${fmtInt(total)} ${total === 1 ? 'item' : 'items'}…`}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          {/* Scaffolded at a single state until the staging session model lands. */}
          <span className="k-selectwrap" style={{ width: 'auto' }}>
            <select
              className="k-btn k-btn--ghost k-batch"
              title="Multi-session claims — one session until the staging model lands"
            >
              <option>All batches</option>
            </select>
            <Icon d={I.chevdown} size={12} />
          </span>

          <div ref={filterRef} style={{ position: 'relative' }}>
            <button
              type="button"
              className={`k-btn k-btn--ghost ${filterCount > 0 ? 'k-btn--active' : ''}`}
              onClick={() => setFilterOpen((o) => !o)}
            >
              <Icon d={I.filter} size={12} /> Filter
              {filterCount > 0 ? <span className="k-filter-count">{filterCount}</span> : null}
            </button>

            {filterOpen ? (
              <div
                className="k-pop"
                style={{ position: 'absolute', top: 'calc(100% + 4px)', left: 0, width: 220, zIndex: 30 }}
              >
                <div className="k-pop-hd">
                  <span>Row status</span>
                  {filterCount > 0 ? (
                    <button
                      type="button"
                      className="k-link"
                      style={{ fontSize: 11 }}
                      onClick={() => {
                        setStatus('')
                        setReview('')
                      }}
                    >
                      Clear
                    </button>
                  ) : null}
                </div>
                <div style={{ padding: 6 }}>
                  {STATUS_FILTERS.map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      className={`k-menu-item ${value === status ? 'k-menu-item--on' : ''}`}
                      onClick={() => {
                        setStatus(value)
                        setFilterOpen(false)
                      }}
                    >
                      {label}
                      {value === status ? <Icon d={I.check} size={12} stroke={2.5} /> : null}
                    </button>
                  ))}

                  {/* Separate from the status list because it is not a status:
                      it cuts across them, and it is the one an adjuster uses to
                      find the work only they can do. */}
                  {blankDescCount > 0 ? (
                    <>
                      <div
                        style={{
                          borderTop: '1px solid var(--k-line)',
                          margin: '6px 0',
                        }}
                      />
                      <button
                        type="button"
                        className={`k-menu-item ${needsDesc ? 'k-menu-item--on' : ''}`}
                        title="Lines Kevin could not describe — type one and they price themselves"
                        onClick={() => {
                          setReview((v) => (v === 'no_desc' ? '' : 'no_desc'))
                          setFilterOpen(false)
                        }}
                      >
                        Needs a description
                        <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span className="k-mono" style={{ fontSize: 11, color: 'var(--k-fg-4)' }}>
                            {fmtInt(blankDescCount)}
                          </span>
                          {needsDesc ? <Icon d={I.check} size={12} stroke={2.5} /> : null}
                        </span>
                      </button>
                    </>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>

          <RoomsPopover
            claimId={claimId}
            items={items}
            roomFilter={roomFilter}
            onFilter={setRoomFilter}
            onNotice={setNotice}
          />

          <button
            type="button"
            className={`k-btn k-btn--ghost ${groupBy ? 'k-btn--active' : ''}`}
            onClick={() => setGroupBy((g) => !g)}
          >
            {groupBy ? (
              <>
                <Icon d={I.check} size={12} stroke={2.5} /> Grouped by class
              </>
            ) : (
              'Group by class'
            )}
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {selected.size > 0 ? (
            <span className="k-claim-sub" title="Bulk delete and re-categorize are mutations — not built yet">
              {selected.size} selected
            </span>
          ) : null}

          <button
            type="button"
            className={`k-btn k-btn--ghost ${docked ? 'k-btn--on' : ''}`}
            onClick={() => {
              const next = !docked
              setDocked(next)
              // Closing must clear BOTH. `docked` and `openRow` encode one
              // thing between them -- whether the panel is up -- and letting
              // them disagree produces two impossible states that were both
              // reachable: clearing only `docked` left `openRow` set, so the
              // rail unmounted and the UNDOCKED branch below immediately
              // rendered the same item as a modal. "Close panel" made the
              // panel bigger.
              if (next) {
                if (openRow === null && visible.length > 0) setOpenRow(visible[0].id)
              } else {
                setOpenRow(null)
              }
            }}
            title={
              docked
                ? 'Close the item panel'
                : 'Open the item panel beside the grid — click any row to inspect it'
            }
          >
            <Icon d={I.pin} size={12} /> {docked ? 'Close panel' : 'Item panel'}
          </button>
          {/* NOT ON THE PUBLIC SAMPLE. Creating a row is a write, and the
              sample is read anonymously, so this button POSTed and came back
              "Missing Bearer token." -- a server string in a toast, on a
              marketing page, under a banner inviting people to try things.
              Editing the existing lines is what the demo is for and that
              still works; a blank row teaches nobody anything. */}
          {/*
            * ALWAYS AVAILABLE, not just while pricing.
            *
            * The automatic refresh only runs while the server says lines are
            * still processing. If that count is already zero and the grid is
            * nonetheless behind -- which is exactly the state where a Unit Cost
            * reads blank in the row and 39.57 in the item drawer -- nothing
            * else would ever ask again, and the adjuster is left staring at a
            * number they cannot trust with no way to challenge it.
            *
            * One click, both queries, no guessing about which one is stale.
            */}
          <button
            type="button"
            className="k-btn k-btn--ghost"
            disabled={rows.isFetching || claim.isFetching}
            title="Fetch the latest prices and totals from the server"
            onClick={() => {
              void queryClient.invalidateQueries({ queryKey: ['claim-items', claimId] })
              void queryClient.invalidateQueries({ queryKey: ['claim', claimId] })
            }}
          >
            {rows.isFetching || claim.isFetching ? 'Refreshing…' : 'Refresh'}
          </button>

          {isSample ? null : (
            <button
              type="button"
              className="k-btn"
              disabled={addItem.isPending}
              onClick={() => addItem.mutate()}
              title="Add a line item without a photo"
            >
              <Icon d={I.plus} size={12} /> Add item
            </button>
          )}
        </div>
      </section>

      {notice ? (
        <div className="k-toast" role="status">
          <span>{notice}</span>
          <button type="button" className="k-link" onClick={() => setNotice(null)}>
            Dismiss
          </button>
        </div>
      ) : null}

      {strandedTotal > 0 || toDescribe || staged.waiting > 0 ? (
        <div className="k-alert-stack">
          {staged.waiting > 0 ? <PendingStagingAlert claimId={claimId} /> : null}
          {/* Capacity waits are a state, not a failure: the lemon wait tone, not
              the special-limits amber or red (rule 12b). No close control -- the alert goes when the lines
              price, and hiding it would lose track of unpriced work. */}
          {strandedTotal > 0 ? (
            <Alert
              tone="wait"
              title={`${fmtInt(strandedTotal)} line${strandedTotal === 1 ? ' is' : 's are'} waiting on a retry`}
              action={
                <button
                  type="button"
                  className={`k-btn k-btn--sm${retryAsk.soften ? ' k-btn--ghost' : ''}`}
                  disabled={retryPreview.isPending || retryRun.isPending}
                  onClick={() => retryPreview.mutate()}
                  title="Check what would re-run, then confirm"
                >
                  {retryPreview.isPending ? 'Checking…' : retryAsk.label}
                </button>
              }
            >
              Pricing was paused, not a problem with these items.
              {/* Per reason, in the order they unstick. Never merged: a provider
                  outage and today's capacity clear on different clocks. */}
              {strandedLines.length > 0 ? ` ${strandedLines.map((l) => l.text).join(' · ')}.` : ''}
              {retryAsk.hint ? ` ${retryAsk.hint}` : ''}
            </Alert>
          ) : null}

          {/* Its own alert, never folded into the count above: Retry will not
              price these now or after any recovery. Someone has to type. */}
          {toDescribe ? (
            <Alert
              tone="info"
              title={toDescribe}
              action={
                status !== 'needs_manual' ? (
                  <button
                    type="button"
                    className="k-btn k-btn--sm k-btn--ghost"
                    onClick={() => setStatus('needs_manual')}
                    title="Filter to unpriced rows; the ones missing a description have a blank Description cell"
                  >
                    Show unpriced
                  </button>
                ) : undefined
              }
            >
              Retry can’t run a line with no description — each one needs what the item is typed in first.
            </Alert>
          ) : null}
        </div>
      ) : null}

      {selected.size > 0 ? (
        <div className="k-ws-bar k-ws-bar--sel">
          <span>{selected.size} selected</span>
          {/*
            * CLEAR IT FROM HERE. The bar announced a selection and offered no
            * way out of it: the only exits were scrolling back to the row you
            * ticked, or select-all-then-deselect-all. Both are work to undo
            * something that took one click, and on a 158-row grid the first
            * one can be a long way up.
            */}
          <button
            type="button"
            className="k-btn k-btn--sm k-btn--ghost"
            title="Clear the selection"
            onClick={() => {
              setSelected(new Set())
              setConfirmDel(false)
            }}
          >
            Clear
          </button>
          <div style={{ display: 'flex', gap: 8 }}>
            <select
              className="k-insp-input"
              style={{ width: 190 }}
              defaultValue=""
              disabled={fileInRoom.isPending}
              title="Sets the room AND the Room/Area text the export prints"
              onChange={(e) => {
                const v = e.target.value
                if (!v) return
                fileInRoom.mutate({ ids: [...selected], roomId: v === 'none' ? null : Number(v) })
                e.target.value = ''
              }}
            >
              <option value="">{fileInRoom.isPending ? 'Filing…' : 'File in room…'}</option>
              {(rooms.data?.rooms ?? []).map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
              <option value="none">— Unfile —</option>
            </select>

            <select
              className="k-insp-input"
              style={{ width: 190 }}
              defaultValue=""
              onChange={(e) => {
                const category = e.target.value
                if (!category) return
                recategorize.mutate({ ids: [...selected], category })
                e.target.value = ''
              }}
            >
              <option value="">Re-categorize…</option>
              <ClassOptionList rules={rules.data} />
            </select>
            {confirmDel ? (
              <>
                {/* Two different promises. The photos line is reassurance --
                    nothing is destroyed. The renumber line is a WARNING, and
                    only on a claim that has actually been sent: line numbers
                    are positions (here and in the export), so removing a row
                    shifts every row beneath it, and the carrier's copy cites
                    the old ones. Silent on an unexported claim, where there is
                    no document to disagree with. */}
                <span className="k-claim-sub">
                  Photos stay on the claim.
                  {claim.data?.exported_at
                    ? ' Lines below these renumber — the export you already sent cites the old numbers.'
                    : ''}
                </span>
                <button
                  type="button"
                  className="k-btn k-btn--sm k-btn--ghost"
                  onClick={() => setConfirmDel(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="k-btn k-btn--sm k-btn--danger"
                  disabled={removeRows.isPending}
                  onClick={() => {
                    setConfirmDel(false)
                    removeRows.mutate([...selected])
                  }}
                >
                  Delete {selected.size}
                </button>
              </>
            ) : (
              <button
                type="button"
                className="k-btn k-btn--ghost k-btn--danger"
                onClick={() => setConfirmDel(true)}
              >
                Delete
              </button>
            )}
          </div>
        </div>
      ) : null}

      {rows.isPending ? <p className="k-note k-ws-note">Loading items…</p> : null}

      {rows.error ? (
        <p className="k-error k-ws-note">
          {rows.error instanceof ApiError && rows.error.status >= 500
            ? 'The server could not return this claim’s items.'
            : 'Could not load items.'}
          {rows.error instanceof ApiError ? (
            <>
              {' '}
              HTTP {rows.error.status}
              {typeof rows.error.detail === 'string' ? ` — ${rows.error.detail}` : ''}
              {/* X-Request-ID is echoed on every response; quoting it is what
                  makes a 5xx traceable on the backend side. */}
              {rows.error.requestId ? (
                <>
                  {' · '}
                  <span className="k-portal-ref">Reference {rows.error.requestId}</span>
                </>
              ) : null}
            </>
          ) : null}{' '}
          <button
            type="button"
            className="k-btn k-btn--sm k-btn--ghost"
            onClick={() => void rows.refetch()}
            disabled={rows.isFetching}
          >
            {rows.isFetching ? 'Retrying…' : 'Retry'}
          </button>
        </p>
      ) : null}

      {rows.data ? (
        <div className={docked && openRow !== null ? 'k-grid-dock' : 'k-grid-dock k-grid-dock--off'}>
          <section className="k-grid" style={gridStyle} data-ws-more={loadingRest ? '1' : undefined}>
            <div className="k-row k-row--head">
              {HEADERS.map(([cls, label]) =>
                cls === 'k-c--check' ? (
                  <div key={cls} className={`k-c ${cls}`}>
                    <button
                      type="button"
                      className={`k-check ${allShown ? 'k-check--on' : ''}`}
                      onClick={toggleAll}
                      aria-label="Select all rows"
                    >
                      {allShown ? <Icon d={I.check} size={10} stroke={2} /> : null}
                    </button>
                  </div>
                ) : (
                  <div key={cls} className={`k-c ${cls}`}>
                    {label}
                    <span
                      className="k-col-resize"
                      onMouseDown={(e) => startResize(HEADERS.findIndex(([c]) => c === cls), e)}
                      onDoubleClick={() =>
                        setCols((prev) =>
                          prev.map((c, j) =>
                            j === HEADERS.findIndex(([hc]) => hc === cls) ? COL_DEFAULTS[j] : c,
                          ),
                        )
                      }
                      title="Drag to resize · double-click to reset"
                    />
                  </div>
                ),
              )}
            </div>

            <div ref={scrollRef} className="k-scroll" onScroll={onScroll}>
            {visible.length === 0 ? (
              <div className="k-ws-empty">
                <div className="k-empty-art k-empty-art--accent">
                  <Icon d={items.length ? I.search : I.camera} size={24} />
                </div>
                <div className="k-ws-empty-t">
                  {items.length ? 'No rows match your search' : 'No items on this claim yet'}
                </div>
                {/*
                  * An empty claim is a STARTING POINT, so it offers the start.
                  *
                  * This said "No items on this claim yet" and stopped. The
                  * only way on was the Add item button in the toolbar, which
                  * is easy to miss on a screen that is otherwise blank — so
                  * an adjuster who deliberately skipped the photo upload
                  * arrived somewhere that looked like a mistake.
                  *
                  * Only on a genuinely empty claim: when a SEARCH empties the
                  * grid, "add an item" is the wrong answer to "I cannot find
                  * the row I am looking for".
                  */}
                {items.length === 0 ? (
                  <div style={{ marginTop: 14, display: 'flex', gap: 10, alignItems: 'center' }}>
                    <button
                      type="button"
                      className="k-btn"
                      disabled={addItem.isPending}
                      onClick={() => addItem.mutate()}
                    >
                      <Icon d={I.plus} size={12} /> Add the first item
                    </button>
                    {/* Points at the CHOOSER, not straight at photos. An
                        empty claim is exactly where someone needs the three
                        options again, and this was the only link off the
                        screen — so "no way back to this page of choices"
                        (owner, 2026-12-03) ended here. */}
                    <Link className="k-link" to={`/claims/${encodeURIComponent(claimId)}/start`}>
                      or add photos, receipts or a written list
                    </Link>
                  </div>
                ) : null}
              </div>
            ) : groups ? (
              groups.map(([category, groupItems], gi) => (
                <div key={category}>
                  <div className="k-grp">
                    <span>
                      {category}
                      <span className="k-grp-n">{groupItems.length}</span>
                    </span>
                  </div>
                  {groupItems.map((item, ii) => (
                    <Row
                      key={item.id}
                      rowIndex={
                        groups.slice(0, gi).reduce((a, [, g]) => a + g.length, 0) + ii
                      }
                      item={item}
                      n={item.lineNo}
                      selected={selected.has(item.id)}
                      active={openRow === item.id}
                      onSelect={() => toggle(item.id)}
                      onOpen={() => setOpenRow(item.id)}
                      onRowClick={docked ? () => setOpenRow(item.id) : undefined}
                      pendingField={pending.get(item.id) ?? null}
                      classRules={rules.data}
                      depRules={rules.data?.rules}
                      onNotice={setNotice}
                      onOverride={(body) => override.mutate({ id: item.id, body })}
                      onEditLine={(body) => editLine.mutate({ id: item.id, body })}
                      onSaveSource={(url) => saveSource.mutateAsync({ id: item.id, url })}
                      isNew={item.id === newRowId}
                    />
                  ))}
                </div>
              ))
            ) : (
              <>
                {padTop > 0 ? <div style={{ height: padTop }} /> : null}
                {visible.slice(startIdx, endIdx).map((item, i) => (
                  <Row
                  key={item.id}
                  rowIndex={startIdx + i}
                  item={item}
                  n={item.lineNo}
                  selected={selected.has(item.id)}
                  active={openRow === item.id}
                  onSelect={() => toggle(item.id)}
                  onOpen={() => setOpenRow(item.id)}
                    onRowClick={docked ? () => setOpenRow(item.id) : undefined}
                    pendingField={pending.get(item.id) ?? null}
                    classRules={rules.data}
                    depRules={rules.data?.rules}
                    onNotice={setNotice}
                    onOverride={(body) => override.mutate({ id: item.id, body })}
                    onEditLine={(body) => editLine.mutate({ id: item.id, body })}
                    onSaveSource={(url) => saveSource.mutateAsync({ id: item.id, url })}
                    isNew={item.id === newRowId}
                    onAppend={
                      item.id === visible[visible.length - 1]?.id
                        ? () => addItem.mutate()
                        : undefined
                    }
                  />
                ))}
                {padBottom > 0 ? <div style={{ height: padBottom }} /> : null}
              </>
            )}
            </div>
          </section>

          {/* The rail's X means "close the panel", not "clear the row".
              Clearing only the row left `docked` true with nothing rendered:
              the toolbar button still read "Close panel" with no panel open,
              and the next row click re-opened it out of nowhere, because row
              clicks are wired only while docked. */}
          {docked && openRow !== null ? (
            <ItemDrawer
              rowId={openRow}
              onClose={() => {
                setOpenRow(null)
                setDocked(false)
              }}
              docked
            />
          ) : null}
        </div>
      ) : null}

      {/*
        * SAY WHAT IS BEING HIDDEN. A filter applied by a link from another
        * screen is otherwise invisible: the grid just looks like a claim with
        * two rows in it, and the way out is a popover the adjuster has no
        * reason to open.
        */}
      {review ? (
        <div className="k-deferbar">
          <Icon d={I.filter} size={13} />
          <span>
            Showing <strong>{REVIEW_LABEL[review]}</strong> only —{' '}
            {fmtInt(visible.length)} of {fmtInt(items.length)}{' '}
            {items.length === 1 ? 'line' : 'lines'}.
          </span>
          <div style={{ flex: 1 }} />
          {/* "Clear filter", not "Show all lines": rule 9d's guard greps for
              that phrase to catch DFY flat-per-line pricing copy, and a guard
              that learns to ignore a false positive stops being read. The
              chip beside this already says what is hidden. */}
          <button type="button" className="k-btn k-btn--sm k-btn--ghost" onClick={() => setReview('')}>
            Clear filter
          </button>
        </div>
      ) : null}

      {rows.data ? (
        <>
          <footer className="k-footer">
            <span>
              {/*
                * ⛔ DO NOT STATE A TOTAL WE DO NOT HAVE YET.
                *
                * The API is newest-first, and the client USED to render its
                * first response straight away -- so a 263-line claim opened on
                * lines 0164-0263, the tail at the top of the grid, and the
                * footer read "Showing 100 of 100 items · All changes saved":
                * a confident wrong total under a confident wrong first row.
                * The owner read it as every age resetting to 1, because the
                * rows he was looking at were not the rows he expected.
                *
                * 5939b3d fixed the ordering (the client now asks for the
                * oldest page first, so the grid opens on 0001). This guard
                * stays, because the TOTAL is still unknown until the last
                * page lands: the count is right now but incomplete, and
                * saying "100 of 100" about a 263-line claim was never only an
                * ordering problem.
                *
                * `isFetchingNextPage` alone did not cover it -- there is a gap
                * between one page settling and the next being requested, and
                * that gap is exactly when the screen looks finished. The
                * question is "are there more pages", not "is a request in
                * flight right now".
                */}
              Showing <strong style={{ color: 'var(--k-fg-2)' }}>{fmtInt(visible.length)}</strong> of{' '}
              {fmtInt(
                loadingRest && countCheck.apiCount > items.length
                  ? countCheck.apiCount
                  : items.length,
              )}{' '}
              {items.length === 1 ? 'item' : 'items'}
              {loadingRest ? (
                <>
                  {' · '}
                  <span style={{ color: 'var(--k-fg-3)' }}>
                    still loading the rest of the claim
                  </span>
                </>
              ) : (
                <>
                  {' · '}
                  {saving ? 'Saving…' : 'All changes saved'}
                </>
              )}
              {/* The count comes from the rows actually rendered, never from the
                  API total alone -- a disagreement means rows are counted that
                  are not lines, and it is surfaced rather than papered over.
                  A GAP in the numbering is not one of those: line numbers are
                  never reused, so a delete leaves a hole by design (rule 22b).
                  It is said plainly in grey rather than shouted in red. */}
              {!countCheck.ok && !rows.hasNextPage ? (
                <span className="k-error">
                  {' · '}
                  {countCheck.rendered !== countCheck.apiCount
                    ? `count mismatch: API reports ${fmtInt(countCheck.apiCount)}, grid holds ${fmtInt(countCheck.rendered)}`
                    : countCheck.duplicates
                      ? 'two lines share a number — do not export until this is resolved'
                      : 'lines are out of order'}
                </span>
              ) : countCheck.hasGaps && !rows.hasNextPage ? (
                <span style={{ color: 'var(--k-fg-4)' }}>
                  {' · '}numbered to {fmtInt(countCheck.maxLineNo)} — numbers are not reused after a
                  delete
                </span>
              ) : null}
            </span>
            <span style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
              <span style={{ color: 'var(--k-fg-4)' }}>↑ ↓ navigate · ⏎ edit</span>
            </span>
          </footer>
        </>
      ) : null}

      {retryPlan ? (
        <div className="k-export-stage k-modal-stage">
          <div className="k-export-scrim" onClick={() => setRetryPlan(null)} />
          <div className="k-export-modal" style={{ maxWidth: 460 }}>
            <div className="k-export-hd">
              <div>
                <div className="k-modal-kicker">Retry deferred</div>
                <div className="k-modal-title">{claim.data?.name ?? claimId}</div>
              </div>
            </div>
            <div className="k-modal-body">
              <div className="k-modal-note">
                <strong>{fmtInt(retryPlan.eligible)}</strong> line
                {retryPlan.eligible === 1 ? '' : 's'} were deferred while pricing was paused, not
                judged — the engine never looked at them. Re-running costs about{' '}
                <strong>{fmtInt(retryPlan.estimated_searches)}</strong> vendor searches. If the
                search provider is still down they wait again; a skipped search isn’t charged.
                {retryPlan.skipped ? (
                  <>
                    {' '}
                    {fmtInt(retryPlan.skipped)} cannot be re-run (nothing to search) and are left
                    alone.
                  </>
                ) : null}
              </div>
              <span className="k-insp-hint">
                Reasons matched: {retryPlan.reasons.join(', ') || 'capacity defaults'}
              </span>
            </div>
            <div className="k-modal-foot">
              <button
                type="button"
                className="k-btn k-btn--ghost"
                onClick={() => setRetryPlan(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="k-btn"
                disabled={retryRun.isPending}
                onClick={() => retryRun.mutate()}
              >
                {retryRun.isPending ? 'Re-queueing…' : `Retry ${fmtInt(retryPlan.eligible)}`}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Undocked, the panel is a modal over the grid. */}
      {!docked && openRow !== null ? (
        <ItemDrawer rowId={openRow} onClose={() => setOpenRow(null)} />
      ) : null}

      {proposalsOpen ? (
        <ProposalsPanel claimId={claimId} onClose={() => setProposalsOpen(false)} />
      ) : null}

      {shareOpen ? (
        <ShareSheet claimId={claimId} onClose={() => setShareOpen(false)} />
      ) : null}

    </div>
  )
}

/**
 * "How this was calculated" for the % Depr. cell. Every value shown is
 * server-authored -- the item's own method and rule version, and the class's
 * schedule from GET /v1/depreciation-rules. Nothing here derives a rate, a
 * useful life or a cap (rule 20).
 */
function DepExplainer({
  item,
  depRules,
  onRelease,
  onClose,
}: {
  item: NumberedItem
  depRules?: Record<string, unknown>
  /** Drop the adjuster's rate and go back to the schedule. */
  onRelease: () => void
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', esc)
    }
  }, [onClose])

  const schedule = item.category ? (depRules?.[item.category] as Record<string, unknown>) : undefined

  return (
    <div ref={ref} className="k-pop k-dep-pop">
      <div className="k-pop-hd">
        <span>How this was calculated</span>
      </div>
      <dl className="k-dep-meta">
        <dt>Rate</dt>
        <dd className="k-mono">{fmtPct(item.depreciation_pct)}</dd>
        <dt>Method</dt>
        <dd>{item.depreciation_method?.replace('_', ' ') ?? '—'}</dd>
        <dt>Content class</dt>
        <dd>{item.category ?? '—'}</dd>
        <dt>Age</dt>
        <dd className="k-mono">{item.age_years ?? 0}</dd>
        {schedule
          ? Object.entries(schedule).map(([key, value]) => (
              <React.Fragment key={key}>
                <dt>{key.replace(/_/g, ' ')}</dt>
                <dd className="k-mono">
                  {value === null ? '—' : typeof value === 'object' ? JSON.stringify(value) : String(value)}
                </dd>
              </React.Fragment>
            ))
          : null}
      </dl>
      {/* "Why is this 55%" and "how do I put it back" are the same question,
          so the release lives here rather than behind a gesture.

          It is a BUTTON, not "clear the cell": focusing a numeric cell blanks
          it, so there is nothing left to delete and blur restores the old value
          -- an adjuster trying to clear their way out would find the rate
          springing back with no explanation. */}
      <div className="k-dep-foot">
        {isManualDepr(item) ? (
          <>
            <p style={{ margin: '0 0 8px' }}>
              This rate is yours, not the schedule’s. It is held through later
              class and age changes.
            </p>
            <button
              type="button"
              className="k-btn k-btn--ghost k-btn--sm"
              onClick={() => {
                onRelease()
                onClose()
              }}
            >
              Back to the schedule
            </button>
          </>
        ) : (
          <p style={{ margin: 0 }}>
            Type a percentage into the cell to override the schedule on this line.
          </p>
        )}
      </div>
    </div>
  )
}

/**
 * The Link column. An engine comp wins; otherwise the adjuster's own proof URL;
 * otherwise the dashed "+ add" chip that captures one. A manually priced line
 * must be able to carry its own substantiation into the export's Source column.
 */
function SourceCell({
  item,
  onSave,
}: {
  item: NumberedItem
  onSave: (url: string | null) => Promise<unknown>
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  /**
   * The committed URL, held from the moment the mutation fires until the
   * server's value arrives. Without this the cell passes through
   * editing=false + prop-still-stale, which renders the empty "+ add" chip --
   * the commit -> empty -> refetch -> value flash. The in-between state must
   * show what was committed.
   */
  const [committed, setCommitted] = useState<string | null>(null)
  /** Escape unmounts the input, which fires blur -- without this the cancel
      would save the very text the adjuster just abandoned. */
  const cancelled = useRef(false)
  const comp = item.alternative_sources?.[0]

  // Release the hold once the server's value matches what we sent.
  useEffect(() => {
    if (committed !== null && (item.manual_source_url ?? '') === committed) setCommitted(null)
  }, [item.manual_source_url, committed])

  /** What the cell shows: the in-flight value first, then the stored one. */
  const shownUrl = committed !== null ? committed || null : item.manual_source_url

  const save = () => {
    if (cancelled.current) {
      cancelled.current = false
      setEditing(false)
      return
    }
    const url = draft.trim()
    setEditing(false)
    // Nothing typed and nothing stored: a blur here must not fire a pointless
    // clear, which would look like a failed save.
    if (!url && !item.manual_source_url) return
    const next = url ? (/^https?:\/\//i.test(url) ? url : `https://${url}`) : null
    // Render it immediately; only a rejection takes it back.
    setCommitted(next ?? '')
    void onSave(next).catch(() => setCommitted(null))
  }

  if (editing) {
    return (
      <input
        className="k-src-input"
        autoFocus
        value={draft}
        placeholder="Paste URL"
        onChange={(e) => setDraft(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') {
            cancelled.current = true
            e.currentTarget.blur()
          }
        }}
      />
    )
  }

  /**
   * A receipt line (§5e) has no Source Link by contract -- the receipt image
   * is the source. Says so instead of offering the "+ add" chip, which would
   * invite pasting a store search over a price the receipt already proves.
   * An adjuster-supplied URL still wins if one was attached.
   */
  if (item.valuation_basis === 'receipt' && !comp?.link && !shownUrl) {
    return (
      <span
        title="Source: purchase receipt"
        style={{ fontSize: 11.5, color: 'var(--k-fg-3)', whiteSpace: 'nowrap' }}
      >
        Receipt
      </span>
    )
  }

  if (comp?.link) {
    return (
      <a
        className="k-src-link"
        href={comp.link}
        target="_blank"
        rel="noreferrer noopener"
        title={`${comp.source ?? 'Comp'} — ${comp.title ?? ''}`}
      >
        Link
      </a>
    )
  }

  if (shownUrl) {
    return (
      <a
        className="k-src-link"
        href={shownUrl}
        target="_blank"
        rel="noreferrer noopener"
        title={`Preparer-supplied source · ${shownUrl}`}
      >
        Link
      </a>
    )
  }

  // A real comp always wins, so a row that HAS engine comps never offers the
  // chip -- even when comp[0] carries no resolved merchant URL.
  if (item.alternative_sources?.length) return <Dash />

  return (
    <button
      type="button"
      className="k-src-add"
      title="Paste a source URL for this price"
      onClick={() => {
        setDraft('')
        setEditing(true)
      }}
    >
      + add
    </button>
  )
}

/** A derived cell with no value reads as a muted dash, as in the prototype. */
function Dash() {
  return <span className="k-dash">—</span>
}

function Money({ value }: { value: number | null | undefined }) {
  return value === null || value === undefined ? <Dash /> : <>{fmtUSD(value)}</>
}

function Row({
  rowIndex,
  item,
  n,
  selected,
  active,
  pendingField,
  classRules,
  depRules,
  onSelect,
  onOpen,
  onRowClick,
  onOverride,
  onEditLine,
  onSaveSource,
  onAppend,
  onNotice,
  isNew,
}: {
  /** Index in the loaded grid -- the row half of a cell's keyboard position. */
  rowIndex: number
  item: NumberedItem
  n: number
  selected: boolean
  active: boolean
  /** Which single field is awaiting the server, if any. */
  pendingField: string | null
  /** The live schedule; the class cell builds its options from it. */
  classRules: DepreciationRules | undefined
  /** The server's depreciation schedule, rendered verbatim in the explainer. */
  depRules?: Record<string, unknown>
  onSelect: () => void
  onOpen: () => void
  /** Set only while the panel is docked: the whole row becomes the target. */
  onRowClick?: () => void
  onOverride: (body: OverrideBody) => void
  onEditLine: (body: Record<string, string | null>) => void
  onSaveSource: (url: string | null) => Promise<unknown>
  /** Client-side rejects (a rate outside 0-100) report the same way as 422s. */
  onNotice: (message: string) => void
  /** Set only on the last row: Enter there appends a new line. */
  onAppend?: () => void
  /** Just created in this session -- highlighted with the header grey. */
  isNew?: boolean
}) {
  const [compsOpen, setCompsOpen] = useState(false)
  const [depOpen, setDepOpen] = useState(false)
  const [pickedCategory, setPickedCategory] = useState<string | null>(null)

  useEffect(() => {
    if (pickedCategory !== null && item.category === pickedCategory) setPickedCategory(null)
  }, [item.category, pickedCategory])
  const unpriced = item.status === 'needs_manual'
  // Capacity waits are NOT adjuster work -- quiet pending state, never amber.
  const waiting = Boolean(unpriced && item.manual_reason && CAPACITY_REASONS.has(item.manual_reason))
  /**
   * Two signals that used to share one code (owner, 2026-09-18):
   *  - special limits -- amber, from the payload's own `special_limits` flag,
   *    never derived from `category` (rule 20);
   *  - an adjuster edit (`manual_reason: manual_class`) -- never flagged. It
   *    used to paint the row amber, which lit up a collectible the moment its
   *    class was changed.
   */
  const specialLimits = item.special_limits === true
  const depAmount = item.depreciation_amount
  // Depreciation is server-owned, so it spins only while age or class -- the
  // two inputs that drive it -- are actually in flight.
  const depRecalculating =
    pendingField === 'age_years' ||
    pendingField === 'category' ||
    pendingField === 'dep_manual' ||
    pendingField === 'depreciation_method'
  const deprManual = isManualDepr(item)
  /**
   * The four server-derived money cells while a write is in flight. They keep
   * their last values -- blanking them was the old flash -- but read as
   * not-yet-settled, which is honest for one round trip and dishonest for
   * nothing at all. Never a computed guess: rule 20.
   */
  const moneyStale = pendingField !== null

  return (
    <div
      data-row-id={item.id}
      className={`k-row${specialLimits ? ' k-row--manual' : ''}${isNew ? ' k-row--new' : ''}${selected ? ' k-row--sel' : ''}${active ? ' k-row--active' : ''}`}
      onClick={onRowClick}
    >
      <div className="k-c k-c--check">
        <button
          type="button"
          className={`k-check ${selected ? 'k-check--on' : ''}`}
          onClick={onSelect}
          aria-label="Select row"
        >
          {selected ? <Icon d={I.check} size={10} stroke={2} /> : null}
        </button>
      </div>

      <div className="k-c k-c--idx">
        <button type="button" className="k-idx-btn" onClick={onOpen} title="Open item">
          {String(n).padStart(4, '0')}
        </button>
      </div>

      <div className="k-c k-c--room">
        <EditableCell
          value={item.room_area ?? ''}
          placeholder="Room / area…"
          pos={{ row: rowIndex, col: 'room' }}
          onCommit={(next) => onEditLine({ room_area: next || null })}
        />
      </div>

      <div className="k-c k-c--qty">
        <EditableCell
          value={String(item.quantity)}
          pos={{ row: rowIndex, col: 'qty' }}
          numeric
          align="right"
          onCommit={(next) => {
            const quantity = parseInt(next, 10)
            if (Number.isFinite(quantity) && quantity >= 1 && quantity !== item.quantity)
              onOverride({ quantity })
          }}
        />
      </div>

      {/* Identity is always correctable, priced or not. These route through
          PATCH /v1/claim_items -- descriptive only: no valuation change, no
          overridden flag, comps untouched. Only rcv goes through override. */}
      <div className="k-c k-c--desc">
        <EditableCell
          value={item.description ?? ''}
          placeholder="Describe the item…"
          pos={{ row: rowIndex, col: 'desc' }}
          onCommit={(next) => onEditLine({ description: next || null })}
          onEnterPastEnd={onAppend}
        />
        {waiting ? <span className="k-pricing-chip">Pricing</span> : null}
      </div>

      <div className="k-c k-c--mfr">
        <EditableCell
          value={item.make_mfr ?? ''}
          pos={{ row: rowIndex, col: 'mfr' }}
          placeholder="—"
          onCommit={(next) => onEditLine({ make_mfr: next || null })}
        />
      </div>

      <div className="k-c k-c--model">
        <EditableCell
          value={item.model_number ?? ''}
          pos={{ row: rowIndex, col: 'model' }}
          placeholder="—"
          mono
          onCommit={(next) => onEditLine({ model_number: next || null })}
        />
      </div>

      {/* Content class is a picker in the design; read-state keeps the caret
          affordance so the column reads the same, without opening a menu. */}
      <div className="k-c k-c--cat">
        {/* A category-only edit KEEPS the comps -- the replacement cost is
            unchanged and still comp-supported. It does re-run depreciation. */}
        <span className="k-selectwrap">
          <select
            className="k-cell k-cell--select"
            /* Show the picked class immediately; the prop is stale until the
               row re-reads, and snapping back to the old value mid-flight is
               the same commit -> empty -> value flash. */
            value={pickedCategory ?? item.category ?? ''}
            disabled={pendingField === 'category'}
            /* A class change IS a valuation edit server-side (4eafa04): the
               engine recomputes the rate and re-evaluates manual_reason, so no
               age_years tag-along is needed to trigger it. */
            onChange={(e) => {
              setPickedCategory(e.target.value)
              onOverride({ category: e.target.value })
            }}
          >
            {item.category ? null : <option value="">—</option>}
            <ClassOptionList
              rules={classRules}
              current={pickedCategory ?? item.category}
            />
          </select>
          <Icon d={I.chevdown} size={10} />
        </span>
      </div>

      {/* Every money cell below is the server's figure, read verbatim. */}
      <div className="k-c k-c--rcv">
        <span className="k-money-sym">$</span>
        <EditableCell
          value={item.rcv === null ? '' : String(item.rcv)}
          pos={{ row: rowIndex, col: 'rcv' }}
          numeric
          decimals
          align="right"
          pending={pendingField === 'rcv'}
          placeholder="0.00"
          title="Per-unit, pre-tax. Editing this clears the comparable sources."
          onCommit={(next) => {
            if (next === '') return
            const rcv = Number(next)
            if (!Number.isFinite(rcv) || rcv < 0 || rcv === item.rcv) return
            // No dialog. The comps drop, the Source cell empties and the basis
            // flips to Manual -- that visible change is the signal. We do not
            // make the adjuster justify a price to the tool.
            onOverride({ rcv })
          }}
        />
      </div>
      <div className={`k-c k-c--ext k-mono${moneyStale ? ' k-cell--stale' : ''}`}>
        <Money value={item.ext_cost} />
      </div>
      <div className={`k-c k-c--tax k-mono${moneyStale ? ' k-cell--stale' : ''}`}>
        <Money value={item.tax} />
      </div>
      <div
        className={`k-c k-c--rcvtax k-mono${item.alternative_sources?.length ? ' k-c--hascomps' : ''}${moneyStale ? ' k-cell--stale' : ''}`}
        style={{ position: 'relative' }}
        onClick={(e) => {
          if (!item.alternative_sources?.length) return
          e.stopPropagation()
          setCompsOpen((o) => !o)
        }}
        title={item.alternative_sources?.length ? 'Comparable listings behind this price' : undefined}
      >
        <Money value={item.rcv_total_incl} />
        {compsOpen ? (
          <CompsPopover comps={item.alternative_sources} onClose={() => setCompsOpen(false)} />
        ) : null}
      </div>
      <div className="k-c k-c--age">
        {/* Items land at age 0 -> ACV = RCV. Entering age is the core loop:
            the server re-runs the engine and returns the four line totals. */}
        <EditableCell
          value={String(item.age_years ?? 0)}
          pos={{ row: rowIndex, col: 'age' }}
          numeric
          align="right"
          pending={pendingField === 'age_years'}
          disabled={item.status === 'needs_manual'}
          title={
            item.status === 'needs_manual'
              ? 'Unpriced — set a price before entering age'
              : 'Age in years; depreciation is recomputed by the server'
          }
          onCommit={(next) => {
            if (next === '') return
            const age = Number(next)
            if (!Number.isFinite(age) || age < 0 || age === item.age_years) return
            onOverride({ age_years: age })
          }}
        />
      </div>

      {/* Depreciation is NEVER computed here. The adjuster may override the
          RATE, but $ Depr. and ACV come back from the server -- spinner until
          they do. Clearing the cell releases the lock back to the schedule. */}
      <div
        className={`k-c k-c--dep k-mono${depRecalculating ? ' k-cell--pending' : ''}${
          deprManual ? ' k-c--depmanual' : ''
        }`}
        style={{ position: 'relative' }}
      >
        {depRecalculating ? (
          <span className="k-dep-spin" title="Recalculating on the server…" />
        ) : (
          <EditableCell
            value={deprCellValue(item.depreciation_pct)}
            pos={{ row: rowIndex, col: 'dep' }}
            numeric
            align="right"
            mono
            placeholder="—"
            disabled={!deprEditable(item)}
            title={
              !deprEditable(item)
                ? 'Unpriced — set a price before entering a rate'
                : deprManual
                  ? 'Your rate, held against later class and age changes. Use “How this was calculated” to put it back on the schedule.'
                  : 'Type a percentage to override the schedule (55 for 55%). The server recalculates $ Depr. and ACV.'
            }
            onCommit={(next) => {
              const entry = parseDeprPercent(next)
              if (!entry.ok) {
                onNotice(DEPR_ERROR_COPY[entry.reason])
                return
              }
              if (!deprChanged(item, entry.fraction)) return
              onOverride(deprOverrideBody(entry.fraction))
            }}
          />
        )}
        {!depRecalculating && item.depreciation_pct !== null ? (
          <>
            <button
              type="button"
              className="k-icon-btn k-dep-info"
              title="How this was calculated"
              onClick={(e) => {
                e.stopPropagation()
                setDepOpen((o) => !o)
              }}
            >
              <Icon d={I.info} size={11} />
            </button>
            {depOpen ? (
              <DepExplainer
                item={item}
                depRules={depRules}
                onRelease={() => onOverride(deprOverrideBody(null))}
                onClose={() => setDepOpen(false)}
              />
            ) : null}
          </>
        ) : null}
      </div>
      <div className={`k-c k-c--depamt k-mono${moneyStale ? ' k-cell--stale' : ''}`}>
        {/* A positive amount WITHHELD -- ACV already subtracts it, so a minus
            sign here would read as a second subtraction. Never -$0.00. */}
        {depAmount === null || depAmount === undefined ? (
          <Dash />
        ) : (
          fmtUSD(Math.max(0, depAmount))
        )}
      </div>
      <div className={`k-c k-c--acv k-mono k-acv${moneyStale ? ' k-cell--stale' : ''}`}>
        <Money value={item.acv_total_incl} />
      </div>

      <div className="k-c k-c--src">
        <SourceCell item={item} onSave={onSaveSource} />
      </div>
    </div>
  )
}
