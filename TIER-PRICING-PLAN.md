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

## 2. The rule every number is designed against

> **No single claim may push a customer into credits.**

Pro fails this today for any total loss. Every number below is chosen to
satisfy it against real observed claim sizes, not against a guess.

---

## 3. Rollover — the primary fix

**Owner's call, 2026-12-29.** The ratio was never the problem; the *shape* was.
Nobody needs 5,000 items every month. They need 5,000 in the month a total loss
lands and 800 for the rest of the year, and a monthly tier bills them twelve
times to cover two spiky months.

> **Unused allowance carries forward, capped at 2x the plan's monthly
> allowance.**

| plan | monthly | may bank up to | ceiling in one month |
|---|---:|---:|---:|
| `pro` | 2,000 | 4,000 | **6,000** |
| `pro_plus` | 5,000 | 10,000 | 15,000 |
| `cat` | 9,000 | 18,000 | 27,000 |

**Why this is nearly free to give away.** COGS is incurred when an item is
produced, not when a month ends. An unused item is pricing budget already
collected and never spent — carrying it forward defers when the margin is
recognised, it does not hand anything over. The 2x cap is what bounds the
liability, and it is the only reason a cap exists at all.

Worked against the owner's own account: one quiet month at the 388-item median
banks ~1,600. The next month's 2,000 plus that bank is 3,600 — which covers
Hansen, the largest real claim in the account, **on Pro, with no upgrade and no
credits.**

### Rules

1. **Consumption order: current month, then bank, then credits, then 402.**
   The bank is a spike reserve, so it must not drain in a normal month.
2. **No rollover while `billing_state` is `trial`.** The 250 is already a
   lifetime pool; there is nothing periodic to carry.
3. **An upgrade keeps the bank.** Those are items already paid for.
4. **A downgrade caps the bank to the new plan's 2x ceiling**, at the next
   period, and never claws back items already produced.
5. **The bank is forfeited on cancellation** — not refundable, not
   transferable, not cash.
6. Rule 9c is untouched: the allowance is charged the first time Kevin PRICES
   an item, once per item ever, and an item that arrives already priced costs
   nothing. Deleting an item still restores nothing, bank included.

### The trade, stated plainly

Rollover cannibalises both credit revenue and tier upgrades, and that is the
point. The Hansen month goes from $1,102.50 to **$249** for anyone carrying a
bank. We are trading ARPU for the removal of the single worst billing surprise
in the product, in a market where the nearest competitor charges $49.99 a
claim. Most accounts should never need a tier at all — which is the intended
outcome, not a leak.

---

## 4. The tiers — the overflow behind rollover

Behind rollover, not in front of it. Most accounts should land on Pro and stay
there; these exist for a NEW account with no bank yet, for a sustained rate
that is genuinely above 2,000 a month rather than merely spiky, and for the
travelling CAT adjuster of section 7.

Flat monthly, unchanged in kind. **No per-claim price, no per-seat price, no
third concept** — the metered dimension is still items, there is still one
number on the invoice, and credits are still the only thing past the
allowance (domain rule 9 survives intact).

| Tier | Price | Items included | Effective / item | COGS @ $0.08 | Margin |
|---|---:|---:|---:|---:|---:|
| **Pro** | $249/mo | 2,000 | $0.125 | $160 | 36% |
| **Pro Plus** *(new)* | $599/mo | 5,000 | $0.120 | $400 | 33% |
| **CAT** *(new)* | $999/mo | 9,000 | $0.111 | $720 | 28% |
| **Enterprise** | custom | volume | — | — | — |

Against the owner's real months:

| Month | Today | Proposed | Saved |
|---|---:|---:|---:|
| Hansen alone (3,138) | $1,102.50 | **$599** (Pro Plus) | $503.50 |
| Hansen + Sweetgum (4,844) | $2,382.00 | **$599** (Pro Plus) | $1,783.00 |
| All nine (7,111) | $4,082.25 | **$999** (CAT) | $3,083.25 |

**Why CAT is $999 for 9,000 and not $1,299 for 12,000** (owner asked which is
mathematically correct, 2026-12-29). $999 at *12,000* is the one option that
does not work — $960 of COGS against $999 is a **3.9% margin**, which is not a
business. At 9,000 the same price holds **27.9%**, marginally better than
$1,299/12,000's 26.1%, and it wins on three other counts:

- **Tighter crossover.** Pro Plus plus credits equals CAT at 5,533 items/month,
  against 5,933 at $1,299 — so fewer accounts are stranded buying credits
  before the tier becomes the rational purchase.
- **Rollover makes the smaller pool safe.** A 9,000 allowance banks to 18,000,
  so the single-month ceiling is 27,000 — far past any real catastrophe month.
  Rollover is precisely what lets the headline number come down.
- **It is under four figures**, which matters because section 7 establishes
  the CAT buyer as one travelling adjuster, not a firm. It also matches the
  owner's own arithmetic: ten of them is $9,990/mo, the "$10k a month" he
  sized the tier against.

**$1,299 for 9,000 was considered and rejected** (owner confirmed $999, 2026-12-29).
It is the margin-maximising option by a wide gap — $0.1443 an item, $579 margin,
**44.6%**, against $999's 27.9%; roughly $320/mo more per customer, or ~$38k a
year across the ten the owner expects. It was turned down on one ground: at
$1,299 the effective rate is **higher than Pro Plus's $0.1198**, so the larger
tier would charge more per item than the smaller one. A reader divides price by
included items, and on a page whose pitch is transparency an inverted curve
reads as a penalty for buying more and invites "why would I upgrade". That is an
optics judgement, not an arithmetic one, and it was made deliberately.

**The margin answer is the comp cache, not the price.** CAT is structurally the
thinnest tier — a travelling catastrophe adjuster self-selects as a heavy user,
so expect utilisation near the cap, whereas most Pro subscribers never approach
2,000. Every margin in the table above is stated at FULL utilisation, which
means Pro's realised margin runs well above 35.7% and CAT's sits close to
27.9%. But CAT is also the highest-volume tier, so it gains most from BACKEND-PROMPTS
53: at a 20% cache hit rate $999/9,000 earns 42.3%, at 40% it earns **56.8%** —
more than the greedier $1,299 earns today. Which is another reason ask 53's
step-zero measurement should land before anyone revisits these numbers.

**Why the discount is shallow on purpose.** Each step is only ~4–10% off the
effective rate below it. The tiers exist to make a large month *predictable*,
not cheap — a steeper curve would make Pro Plus the rational purchase for a
Pro-sized customer and cannibalise the base tier.

### Terms attached to the tiers

1. **Month to month, switchable in both directions.** CAT work is seasonal.
   Nobody commits to $999 permanently for a storm season, and a tier you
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

## 5. The $1 start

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

## 6. Page changes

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

## 7. Who this is for, and what the owner settled

Answered by the owner, 2026-12-29, correcting earlier working assumptions in
this document's own analysis:

**The buyer is the public adjuster, or the insured where there is no PA.**
Contents is their responsibility. An **independent adjuster is NOT the
market** — an IA does not work a contents claim on the carrier's behalf at
their own expense. Consequence for the ladder: the "a solo IA on a $300–$700
carrier fee schedule cannot carry $999 a month" objection is **void**, because that
person was never the customer. ⚠️ `design/CLAUDE.md` rule 9 still describes Pro
as being "for individual independent adjusters", which reads against this.
Flag it to the owner rather than relying on either wording; that file is his.

**CAT stays a SOLO tier, beside Pro and Pro Plus — not an Enterprise or shop
tier.** An earlier draft of this document recommended moving it next to
Enterprise, on the assumption that a four-figure price implies a firm. Wrong: the owner
describes the CAT buyer as *"a traveling public adjuster going from cat to
cat"* — one person, chasing catastrophes. Rare, not corporate. His own framing:
*"probably isn't going to be that many people… but 10 out of the entire country
is 10k a month which we'll happily take."* Price it for the individual, expect
a small count, and do not bury it under Enterprise.

**The fee base is what is COLLECTED, not RCV produced.** This kills any
"Kevin costs X% of your fee" arithmetic run off a worksheet total — depreciation
withheld, ACV-first payments and policy limits all sit in between. Measured on
his own claims: Hansen produced $415,588 of RCV and paid about **$16k at 6%**;
Sweetgum produced $409,036 and paid about **$10k**. So Pro Plus at $599 is
roughly **3.7% of the fee on a Hansen**, not the ~1.5% an RCV-based reading
suggested. Still defensible against the 3–8% a professional tool in this trade
normally costs — but it is not a rounding error, and no customer-facing surface
should imply it is. The rate also varies by claim, negotiated percentage and
policy limits; 6% happens, so treat 8–10% as typical rather than given.

### Still open

Monthly **cadence**. The 15 claims measured above accumulated over a window
that is not visible from the claims list, and rollover's whole value depends on
the ratio of quiet months to spiky ones. If a quiet month is rare, the bank
rarely fills and the tiers carry more weight than section 3 assumes.

---

## 8. Guards

`check-domain-rules.py` already greps for per-seat and per-claim language and
for a dead free-claim offer. When this ships it needs two additions:

1. Flag "first claim" within ~40 characters of a price — catches "$1 first
   claim" drifting back in after the wording rule above.
2. Flag a tier name beside a per-claim figure.

Domain rules 9, 9b and 9c in `design/CLAUDE.md` need amending in the same pass.
That is the owner's file and the owner's edit; this document is the input to
it, not a substitute.
