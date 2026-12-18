/** Mirrors kevin-backend schemas.py. Regenerate from /openapi.json when it drifts. */

/** The plan an account is actually on. `comped` is granted from the admin
 *  console: $0, full features, and it receives no Stripe events at all. */
export type BillingPlan = 'free' | 'pro' | 'enterprise' | 'comped'

/**
 * Dunning state, and deliberately ORTHOGONAL to `plan`: a card failure leaves
 * an account on `pro` and moves it to `past_due`, so the UI warns without
 * locking anyone out mid-claim. Never infer one from the other.
 */
export type BillingState = 'trial' | 'active' | 'past_due' | 'canceled'

/**
 * The metered dimension (CLAUDE.md rule 9), nested under `quota` on /v1/me.
 *
 * `items_remaining` is SERVER-COMPUTED headroom. Render it; do not recompute it
 * from included + credits - used, which would silently disagree the moment the
 * backend changes how credits are consumed (rule 20).
 *
 * The count is APPEND-ONLY: `items_used` records items PRODUCED, not items
 * kept, so deleting a row never returns quota -- the pricing lookups behind it
 * are already paid for.
 */
export type Quota = {
  plan: BillingPlan
  billing_state: BillingState
  /** The plan's allowance. Free = 250 one-time; Pro = 2,000 a billing month. */
  included_items: number
  items_used: number
  items_remaining: number
  /** Purchased credits still unspent. ADDED to the allowance, never replacing it. */
  credit_balance: number
  period_start?: string | null
  /** null on a plan with no billing period. */
  period_end?: string | null
}

/** Re-exported so callers type `/v1/me` from one place. */
export type { BusinessProfile } from './business-rules'
import type { BusinessProfile } from './business-rules'

export type MeResponse = {
  id: string
  email: string | null
  roles: string[]
  is_admin: boolean
  /**
   * Optional because an older backend may not serve it. The UI renders what the
   * payload carries and says billing is unavailable rather than inventing a
   * plan (rule 20).
   */
  quota?: Quota
  /**
   * The FIRM's letterhead (backend 0058). Never null once the backend serves
   * it -- an account that has never opened Settings gets an all-null profile,
   * and the documents simply print no letterhead. Optional here only because
   * an older backend does not send the block at all.
   */
  business?: BusinessProfile
}

/**
 * Derived by the backend -- never settable directly. Six values (FRONTEND.md):
 * the first four are flavours of OPEN; `closed` and `archived` follow the
 * close/archive actions. ClaimStatusChip collapses them for display.
 */
export type ClaimStatus =
  | 'draft'
  | 'processing'
  | 'in_review'
  | 'exported'
  | 'closed'
  | 'archived'

export type StatusCounts = {
  processing: number
  completed: number
  needs_manual: number
  failed: number
  overridden: number
}

export type ClaimSummary = {
  claim_id: string
  name: string
  status: ClaimStatus
  insured_name: string | null
  carrier: string | null
  policy_number: string | null
  claim_number: string | null
  loss_type: string | null
  date_of_loss: string | null
  loss_address: string | null
  /** A fraction: 0.0825 = 8.25%. */
  tax_rate: number | null
  exported_at: string | null
  item_count: number
  /** Every photo on the claim -- staged AND directly attached. */
  photo_count: number
  archived_at: string | null
  closed_at: string | null
  staging_status: string | null
  /** Tax-inclusive sums of the per-line worksheet totals. Read verbatim. */
  total_rcv: number | null
  total_acv: number | null
  /** Shipped a004e82 / migration 0037 -- no longer restated client-side. */
  total_tax: number | null
  total_depreciation: number | null
  status_counts: StatusCounts
  created_at: string
  updated_at: string
}

export type ClaimListResponse = {
  claims: ClaimSummary[]
  count: number
  limit: number
  offset: number
}

/** status on a worksheet row. */
export type ItemStatus = 'processing' | 'completed' | 'failed' | 'overridden' | 'needs_manual'

/** Why a row is unpriced. quota_/budget_exhausted are CAPACITY waits, not adjuster work. */
/**
 * Statuses that mean the claim is off the working set.
 *
 * `closed` and `archived` are DERIVED and both outrank processing, so a shelved
 * claim can still have lines pricing. Defined once: two copies of this had
 * already appeared, and a divergent answer shows up as a menu offering
 * "Re-open" on a live claim.
 */
export const CLOSED_STATUSES: readonly string[] = ['closed', 'archived']

export type ManualReason =
  | 'manual_class' | 'luxury_brand' | 'low_sample' | 'no_comps' | 'no_query'
  | 'no_description' | 'vision_unavailable' | 'low_confidence_high_value'
  /**
   * A WATCH that priced above $750 including the claim's sales tax (backend
   * 2026-11-08). Watches now price from the ordinary retail and resale market
   * rather than jewellery sellers, so one worth more than the limit goes to an
   * adjuster.
   *
   * A SIBLING OF low_confidence_high_value, not of no_comps: the pipeline DID
   * find a price. `alternative_sources` stays on the row, so the drawer shows
   * the evidence, and the withheld figure is on the audit trail as
   * `withheld_rcv` / `withheld_rcv_with_tax` beside `limit_with_tax`.
   *
   * Distinct from `manual_class` (fine jewellery, appraisal-only) and
   * `luxury_brand` (the brand itself is the trigger) — this one is about the
   * NUMBER, so a cheap watch prices normally.
   */
  | 'watch_over_limit'
  /**
   * The line would have priced at $250 or more, but the listings behind it
   * disagree too widely to price from -- the 90th-percentile listing is 20x or
   * more the 10th (backend 2026-12-18, env `SPREAD_ALARM`). What it really
   * means is that the search returned TWO DIFFERENT PRODUCTS at once: the live
   * example was a ~$3 roll of electrical tape searched as "electrical tape
   * dispenser", which found tape at $5-$197 and packing-tape MACHINES at
   * $830-$9,844, and priced at $1,115.23.
   *
   * Another sibling of low_confidence_high_value: a price exists, `confidence`
   * and `alternative_sources` stay on the row, and the held figure is on the
   * audit trail as `withheld_rcv` beside `price_spread` and `spread_ratio`.
   * Never a capacity wait -- Retry deferred does not touch it.
   */
  | 'comps_disagree'
  | 'valuation_error' | 'quota_exhausted' | 'budget_exhausted' | 'vendor_unavailable'
  | 'placeholder_row' | 'not_priced' | 'enqueue_failed'
  /**
   * A line read off a PURCHASE RECEIPT (§5e) where part of it was faded, cut
   * off or uncertain -- flagged, never guessed. Free, and NOT a capacity wait:
   * Retry deferred never touches it. The line keeps whatever was read; an
   * unreadable purchase date leaves `age_years` null.
   */
  | 'receipt_unreadable'

/**
 * Reasons that mean "pricing was paused", not "act on this": deferred, never
 * attempted, re-run by Retry deferred. `vendor_unavailable` (backend 0fe58d9)
 * is a search-provider outage; rows deferred between 3c766bd and that release
 * carry quota_exhausted for the same cause.
 */
export const CAPACITY_REASONS: ReadonlySet<string> = new Set([
  'quota_exhausted',
  'budget_exhausted',
  'vendor_unavailable',
])

/**
 * One comparable listing behind a price.
 *
 * `kind` is the load-bearing field and was missing until this audit. Per the
 * API contract, a `retail` comp is sold new and drives a depreciated retail
 * RCV, while a `resale` comp comes from the used/secondary market and prices
 * the item on the `comparable_sale` basis -- published RAW, with no gross-up,
 * so the resale median IS the RCV.
 *
 * Rendering both identically invited an adjuster to read a used-market price as
 * a new-replacement one on a document whose whole value is defensibility.
 */
export type Comp = {
  title?: string
  source?: string
  price?: number | string
  link?: string
  kind?: 'retail' | 'resale'
  /**
   * The adjuster chose this comp (`POST …/select_comp`, backend 2026-10-07).
   *
   * At most one comp carries it, and only on a line someone has chosen on. It
   * OUTRANKS the arithmetic match, because two comps can share a price and
   * "the comp whose price equals the RCV" then cannot say which was picked.
   * Absent on every untouched line, where nearest-RCV still holds.
   */
  selected?: boolean
}

/** `POST /v1/claim_items/{row_id}/select_comp`. */
export type SelectCompResponse = {
  status: string
  row_id: number
  alternative_sources: Comp[]
  source_link: string | null
  /** "needed" = the chosen listing has no store page; prompt for one. */
  link_status: 'resolved' | 'needed'
}

export type ClaimItem = {
  id: number
  claim_id: string
  room_id: number | null
  status: ItemStatus
  manual_reason: ManualReason | null
  /**
   * Special-limits class (Jewelry, Firearms, Fine Arts, Furs): the coverage-cap
   * cue, amber on the row. Its OWN signal -- never `manual_reason`, which marks
   * adjuster edits and is never flagged (owner, 2026-09-18). Requested from the
   * backend; absent until it ships, and then no row is amber.
   */
  special_limits?: boolean
  /**
   * What vision read off the photos, post-promote and adjuster-facing.
   *
   * Deliberately NOT on the staging card (rule 23): a machine's guess at an
   * item's identity must not anchor the adjuster's read of a set before they
   * have reviewed it. Here, on a line that could not be priced, it is the
   * starting point for the description the line needs.
   */
  suggested_description?: string | null
  /**
   * `receipt` (§5e): the regular price printed on the insured's purchase
   * receipt. No search, no comps, no Source Link -- the receipt image is the
   * source, and it never counts toward the plan.
   */
  valuation_basis: 'retail' | 'like_kind_new' | 'comparable_sale' | 'manual' | 'receipt' | null
  is_manually_queried: boolean
  category: string | null
  query: string | null
  room_area: string | null
  make_mfr: string | null
  model_number: string | null
  description: string | null
  quantity: number
  /**
   * HOLDBACK RECOVERY, post-settlement. `claimed_rcv` is what the insured
   * actually spent replacing the item and `replaced_qty` how many units --
   * PAIRED, because an amount without a count computes $0 recoverable on money
   * genuinely owed. `recoverable` is SERVER-computed
   * (max(0, min(rcv_total_incl, claimed_rcv) - acv_total_incl), with a partial
   * ratio); never derive it here.
   */
  claimed_rcv?: number | null
  replaced_qty?: number | null
  recoverable?: number
  /** The replacement receipt. One per line; re-upload replaces the pointer. */
  receipt_url?: string | null
  /** PER-UNIT, PRE-TAX. The worksheet money columns are the *_incl fields. */
  rcv: number | null
  acv: number | null
  tax: number | null
  /** Server-computed; satisfies ext_cost + tax == rcv_total_incl exactly. */
  ext_cost: number | null
  rcv_total_incl: number | null
  depreciation_amount: number | null
  acv_total_incl: number | null
  /** A FRACTION: 0.30 = 30%. */
  depreciation_pct: number | null
  depreciation_method: 'straight_line' | 'bracketed' | 'custom' | null
  pcs_code: string | null
  confidence: number | null
  age_years: number | null
  /**
   * The line's permanent number, assigned at creation and never reused, so a
   * delete leaves a gap instead of renumbering the rows beneath it. Absent
   * until the backend ships it (BACKEND-PROMPTS 10); `numberRows` falls back
   * to position while any row lacks one.
   */
  line_no?: number | null
  alternative_sources: Comp[]
  /**
   * How many listings the price was selected from -- the whole trimmed bucket,
   * not the handful in `alternative_sources`, which it usually exceeds.
   *
   * NULL means NOT RECORDED: every line priced before the field shipped, and
   * every hand-entered price, which comes from no bucket. The backend never
   * sends 0, because "priced from no listings" would be a different and false
   * statement -- so a 0 arriving here is treated as null too.
   */
  comp_sample_size?: number | null
  /**
   * The adjuster's own proof URL, for lines Kevin did not price (or whose
   * comps were dropped by a manual price). Set through the DESCRIPTIVE patch,
   * so it never touches valuation.
   */
  manual_source_url: string | null
  error: string | null
  created_at: string | null
  updated_at: string | null
}

export type ClaimItemListResponse = {
  items: ClaimItem[]
  /** TOTAL matching rows, not just this page. */
  count: number
  limit: number
  offset: number
}

/** One capture backing a line item. Carries NO image_url by design. */
export type ItemPhoto = {
  photo_id: number
  is_primary: boolean
  note: string | null
  room: string | null
}

export type ClaimItemDetail = ClaimItem & {
  depreciation_rule_version: string | null
  market_comp: number | null
  ceiling_used: number | null
  dep_manual: number | null
  /** ADJUSTER-FACING ONLY. Never export it, never present it as a warning. */
  substitution_note: string | null
  valuation_engine_version: string | null
  overridden_by: string | null
  overridden_at: string | null
  override_reason: string | null
  /** Short-lived (~5 min) signed URL. Do not persist. */
  image_url: string | null
  /** Empty is NORMAL -- single-photo and written-import items never stage. */
  photos: ItemPhoto[]
}

export type ThumbnailsResponse = {
  thumbnails: { id: number; image_url: string | null }[]
}
