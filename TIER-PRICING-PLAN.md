# TIER-PRICING-PLAN.md — the volume allowance, and the $1 start

Spec for the pricing change the owner called on **2026-12-29**: *"ok lets keep
the model but fix the allowance"*, plus *"your first content claim is $1 or
something like that to onboard, i don't want a free claim i want them to have
some skin in the game."*

This is a **spec, not an edit.** `src/pages/PricingPage.tsx` and
`design/components/pricing.jsx` are marketing-owned; the numbers below are for
that session to apply, and for the backend ask that travels with it
(BACKEND-PROMPTS 52).

---

## 1. What is wrong today

Measured against the owner's live account, read 2026-12-29: **15 open claims,
7,131 items, $1,135,002.81.** The nine real ones:

| Claim | Items | Photos |
|---|---:|---:|
| Hansen — Contents | **3,138** | 2,489 |
| 68 Sweetgum Ln | **1,706** | 1,552 |
| 176 Stuyvesant Dr | 940 | 978 |
| Hansen — Contents 1 | 405 | 405 |
| Shada | 388 | 445 |
| Robyn Beck | 260 | 340 |
| Robyn Beck | 160 | 208 |
| Jessica Lisa | 92 | 96 |
| S. River Rd | 22 | 25 |

The distribution is severely skewed: the **median claim is 388 items** and the
**top two are 68% of everything produced.** The consequence is one sentence
long:

> **A single real claim is larger than the entire monthly allowance.**
> Hansen is 3,138 items against Pro's 2,000 — 1.57× a full month, in one claim.

What that costs, if those claims land in one billing month:

| Month | Billed today | COGS @ $0.08/item | Markup |
|---|---:|---:|---:|
| Hansen alone (3,138) | **$1,102.50** | $251 | 4.4× |
| Hansen + Sweetgum (4,844) | **$2,382.00** | $388 | 6.1× |
| All nine (7,111) | **$4,082.25** | $569 | 7.2× |

For comparison, iContentsPro would bill the same nine claims at **$449.91**
(9 × $49.99), because their unit is the claim and ours is the item — their
price does not move with claim size and ours does.

**The credit price is not the bug.** $0.75 is 6× Pro's effective $0.125, set
deliberately so credits can never undercut a subscription, which is what makes
them safe to leave switched on during a trial (`CREDIT_PRICE` in
`src/lib/billing.ts`, and domain rule 9). That reasoning is sound and stays.
The bug is that **credits have become the price of a normal total-loss month**
when they were designed as an overflow valve for an edge case.

---

## 2. The rule the tiers are designed against

> **No single claim may push a customer into credits.**

Pro fails this today for any total loss. Every number below is chosen to
satisfy it against real observed claim sizes, not against a guess.

---

## 3. The tiers

Flat monthly, unchanged in kind. **No per-claim price, no per-seat price, no
third concept** — the metered dimension is still items, there is still one
number on the invoice, and credits are still the only thing past the
allowance (domain rule 9 survives intact).

| Tier | Price | Items included | Effective / item | COGS @ $0.08 | Margin |
|---|---:|---:|---:|---:|---:|
| **Pro** | $249/mo | 2,000 | $0.125 | $160 | 36% |
| **Pro Plus** *(new)* | $599/mo | 5,000 | $0.120 | $400 | 33% |
| **CAT** *(new)* | $1,299/mo | 12,000 | $0.108 | $960 | 26% |
| **Enterprise** | custom | volume | — | — | — |

Against the owner's real months:

| Month | Today | Proposed | Saved |
|---|---:|---:|---:|
| Hansen alone (3,138) | $1,102.50 | **$599** (Pro Plus) | $503.50 |
| Hansen + Sweetgum (4,844) | $2,382.00 | **$599** (Pro Plus) | $1,783.00 |
| All nine (7,111) | $4,082.25 | **$1,299** (CAT) | $2,783.25 |

**Why the discount is shallow on purpose.** Each step is only ~4–10% off the
effective rate below it. The tiers exist to make a large month *predictable*,
not cheap — a steeper curve would make Pro Plus the rational purchase for a
Pro-sized customer and cannibalise the base tier.

### Terms attached to the tiers

1. **Month to month, switchable in both directions.** CAT work is seasonal.
   Nobody commits to $1,299 permanently for a storm season, and a tier you
   cannot leave is a tier nobody enters.
2. **Upgrading mid-cycle is prorated and the allowance is topped up
   immediately** — the moment someone needs a bigger tier is the moment they
   are mid-claim and blocked.
3. **Downgrading takes effect at the next period**, never retroactively.
4. **Credits stay $0.75 at every tier.** Unchanged, and now genuinely the edge
   case they were designed to be.
5. **The allowance is still charged only on items Kevin PRICES** (domain rule
   9c as amended 2026-12-03). Imported pre-priced rows cost nothing at any
   tier. This is why Hansen and Sweetgum show more items than photos.

---

## 4. The $1 start

**Owner, 2026-12-29:** *"i don't want a free claim i want them to have some
skin in the game."* Agreed on the substance. One wording change, and the
reason matters:

> It is **"$1 to start"**, never **"$1 for your first claim."**

**Why.** The moment a claim is the thing being priced, two things follow that
the pricing model spent a year removing. First, it reintroduces the claim as a
billing unit, which domain rule 9 killed deliberately. Second, and worse, it
invites the only question that matters next — *"so what does the second claim
cost?"* — and every answer to that question is a per-claim slope. "$1 to
start" has no second question: it buys entry, and what follows is the trial
that already exists.

**What it actually is:** the card is already collected and verified at signup
(domain rule 9b — the anti-fraud step and the `card_added` conversion event).
This charges it **$1 instead of $0**. Nothing else about the trial changes.

| | Before | After |
|---|---|---|
| Card at signup | verified, not charged | **charged $1** |
| Trial allowance | 250 items, lifetime, no deadline | unchanged |
| Expiry | none — ends at the 250th item | unchanged |
| Then | $249/mo Pro | unchanged |

**Keep the 250-item cap.** The $1 is a qualification step, not a fraud
control — it does not cap exposure. 250 items is what holds a throwaway signup
to roughly $20 of API spend instead of $160 (domain rule 9b). The two defences
are additive; do not trade one for the other.

**Net is about $0.67.** Card processing takes roughly $0.33 of the dollar. That
is fine and expected — this buys intent, not revenue — but nobody should model
it as income.

**Note the competitive origin.** iContentsPro publishes a "$1 signup" on their
own pricing page (read 2026-12-29). Matching the *offer* is sensible; importing
their *unit* is not, which is the whole point of the wording rule above.

---

## 5. Page changes

### `/pricing`
- The tier table goes from two columns to four: **Pro · Pro Plus · CAT ·
  Enterprise**. Pro stays visually primary — it is still the plan for the
  single adjuster, and the new tiers must not read as the main path.
- Each tier states its included item count in the same breath as its price.
  The allowance is the product, not a footnote.
- **One line of plain-language guidance beats a calculator:** *"A typical
  contents claim is 100–500 items. A total loss can be 1,000–3,000."* That
  sentence does more work than any slider, and it is true against real data.
- The usage note required by domain rule 9c stays on every surface that shows
  a meter: deleting an item does not restore allowance, and **you are charged
  for items Kevin prices.**
- CTA becomes **"Start for $1"** wherever it currently offers a free trial.

### `/signup` and every trial CTA site-wide
- "Start free" → **"Start for $1"**.
- The trial explainer keeps its current shape — 250 items, no deadline — and
  adds nothing about claims.
- **Never print a day count, a countdown, or a renewal date beside the trial
  allowance** (domain rule 9b). Unchanged and still load-bearing.

### Billing settings (`SettingsBilling`, `StorageUsageCard`)
- The plan card shows the current tier, its allowance, items used and items
  remaining.
- **Add the upgrade prompt at the point of pain:** when usage passes ~80% of
  the allowance, offer the next tier beside the credit block, with the
  arithmetic shown — *"2,400 of 2,000 items used. Pro Plus is $599 for 5,000;
  the same overage in credits is $300."* A customer who can see both numbers
  picks correctly, and the tier is usually the right answer.
- Storage tiering (500 GB, $19/mo per extra 500 GB) is untouched by this.

### What must NOT appear anywhere
- Per-claim or per-seat pricing, seat grids, "$X per claim" (domain rule 9).
- "First claim free", "free trial claim", any claim-denominated offer.
- A trial day count, countdown or expiry (domain rule 9b).
- A post-pay overage or any second price past the allowance (domain rule 9).

---

## 6. Open question for the owner

The tiers are sized against observed claim **sizes**, not a measured monthly
**cadence** — the 15 claims above accumulated over an unknown window. If the
real rate is, say, two total losses a month every month, CAT at 12,000 may be
the common tier rather than the rare one, and the ladder should be re-cut
around that. Worth answering before this ships.

---

## 7. Guards

`check-domain-rules.py` already greps for per-seat and per-claim language and
for a dead free-claim offer. When this ships it needs two additions:

1. Flag "first claim" within ~40 characters of a price — catches "$1 first
   claim" drifting back in after the wording rule above.
2. Flag a tier name beside a per-claim figure.

Domain rules 9, 9b and 9c in `design/CLAUDE.md` need amending in the same pass.
That is the owner's file and the owner's edit; this document is the input to
it, not a substitute.
