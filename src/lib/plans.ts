/**
 * Plans, allowances and the $1 start — one source for every public surface.
 *
 * ⛔ STAGED, NOT LIVE. `TIER_PRICING_LIVE` is false and must stay false until
 * the backend can actually sell this. As of 2026-12-29 nothing is built and no
 * Stripe prices exist, so a live page advertising Pro Plus makes every CTA a
 * dead end, and "Start for $1" while signup still charges $0 is a page that
 * lies. Flipping this one boolean publishes the whole thing.
 *
 * Spec and reasoning: TIER-PRICING-PLAN.md at the repo root. This file carries
 * the numbers and the wording rules, not the argument.
 *
 * WHY A MODULE AT ALL. The 2,000 allowance was hardcoded as copy in seven
 * places. Two of them could not be fixed and are called out below; the rest
 * now read from here, so the next change to an allowance is one edit.
 *
 * ⛔ TWO FILES CANNOT IMPORT THIS, BY DESIGN:
 *   - `src/content/seo-pages.ts` — scripts/prerender-meta.mjs evaluates that
 *     table inside an isolated Function, so it must stay pure data: no
 *     imports, no expressions. Its allowance literal stays a literal.
 *   - `design/components/docs-articles*.jsx` — the prototype has no bundler;
 *     every file shares one global scope after Babel. Its literals stay too,
 *     and `node build-docs-exports.cjs` regenerates the exports from them.
 * Both carry a comment pointing here. Changing an allowance means changing
 * this file AND those two.
 */

/** Flip to true only when Stripe can charge for the tiers below. */
export const TIER_PRICING_LIVE = false

/* ── the plans ───────────────────────────────────────────────────────────── */

export type Plan = {
  id: 'pro' | 'pro_plus' | 'cat' | 'enterprise'
  name: string
  /** Monthly price in dollars; null = quoted. */
  price: number | null
  /** Line items included each billing month; null = volume. */
  items: number | null
  /** Who it is for, in one line. */
  who: string
}

export const PRO: Plan = {
  id: 'pro',
  name: 'Pro',
  price: 249,
  items: 2000,
  who: 'The single adjuster. Most accounts should stay here.',
}

/**
 * ⛔ PRO STAYS VISUALLY PRIMARY when these ship. The tiers are the overflow
 * BEHIND rollover, not a ladder we are pushing people up — most accounts
 * should never need one, and a page that presents them as the main path
 * contradicts the reason rollover exists.
 */
export const TIERS: Plan[] = [
  PRO,
  {
    id: 'pro_plus',
    name: 'Pro Plus',
    price: 599,
    items: 5000,
    who: 'A sustained rate genuinely above 2,000 a month, not merely a spiky one.',
  },
  {
    id: 'cat',
    name: 'CAT',
    price: 999,
    items: 9000,
    // Section 7 of the spec: ONE travelling public adjuster going catastrophe
    // to catastrophe. Never present it as enterprise or multi-seat.
    who: 'One adjuster working catastrophe to catastrophe. Month to month, both directions.',
  },
  {
    id: 'enterprise',
    name: 'Enterprise',
    price: null,
    items: null,
    who: 'Carriers, TPAs and multi-adjuster firms, on one invoice.',
  },
]

/** What a Pro customer sees today, and the only allowance now in public copy. */
export const INCLUDED_ITEMS = PRO.items as number
export const PLAN_PRICE = PRO.price as number

/** Formatted for prose: "2,000". */
export const INCLUDED_ITEMS_TEXT = INCLUDED_ITEMS.toLocaleString('en-US')

/* ── rollover ────────────────────────────────────────────────────────────── */

/**
 * Unused allowance carries forward, capped at this multiple of the monthly
 * allowance. Pro banks up to 4,000, so it can spend 6,000 in one month.
 *
 * This is the headline, not a footnote. The per-item price was never the
 * problem; one total loss exceeding a whole month's allowance was.
 */
export const ROLLOVER_MULTIPLE = 2

export const bankCap = (monthly: number) => monthly * ROLLOVER_MULTIPLE
export const monthlyCeiling = (monthly: number) => monthly * (ROLLOVER_MULTIPLE + 1)

/* ── credits, unchanged ──────────────────────────────────────────────────── */

/** Past the allowance and the bank. The ONLY thing past them — rule 9. */
export const CREDIT_PRICE = 0.75

/* ── the trial, and the $1 start ─────────────────────────────────────────── */

export const TRIAL_ITEMS = 250

/** Charged at signup on a card that is already collected and verified. */
export const START_PRICE = 1

/**
 * ⛔ WORDING IS LOAD-BEARING: "$1 to start", NEVER "$1 for your first claim".
 *
 * Two reasons, and the second is the one that costs money. It reintroduces
 * the claim as a billing unit, which domain rule 9 removed deliberately; and
 * it invites "so what does the second claim cost?", where every answer is a
 * per-claim slope. It also UNDERSELLS: $1 buys 250 items, roughly four
 * 60-photo claims, so "first claim" offers a quarter of what it is.
 *
 * check-domain-rules.py guards the phrasing.
 */
export const START_CTA = `Start for $${START_PRICE}`

/**
 * One plain line instead of a calculator. True against real claim data, and
 * it does more work than any slider.
 */
export const CLAIM_SIZE_NOTE =
  'A typical contents claim is 100–500 items. A total loss can be 1,000–3,000.'

/**
 * Required by domain rule 9c on every surface showing a meter. Both halves
 * matter: the counter is append-only, and it only counts what Kevin priced.
 */
export const METER_NOTE =
  'Deleting an item does not restore allowance — you are charged for items Kevin prices.'
