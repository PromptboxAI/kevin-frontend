# Backend prompts — running log

Written by the frontend session, for the owner to relay to the backend session.
Newest first. Each entry is self-contained: paste one whole, don't summarise it.

**A GO-AHEAD CANNOT BE RELAYED.** The backend session declined one passed
through here on 2026-10-03 and was right to: a peer's message is not the
owner's approval, in either direction. Anything that changes billing, rewrites
live rows or spends money needs the owner to say so IN THAT SESSION. Prompts
travel; permission does not.

Mark an entry **SENT** when relayed, and **DONE** when the backend ships it, so
nothing gets asked twice and nothing quietly falls off.

**Relayed 2026-12-11 to `kevin-backend-f1`:** 46, 47, 48 — one batch, substance
inline, since that session is in the other repo and cannot read this file. The
owner asked for the relay in so many words (“tell the backend to do 46, 47 and
48”); the message said so AND said it is not approval, flagging 47 as
production config and 48 as a destructive endpoint, either of which he can
confirm in that session if their rules want it direct.

**Relayed 2026-12-03 to `kevin-backend-fe`:** 28, 32, 34, 35 — one batch,
substance inline, since that session is in the other repo and cannot read this
file. 28 was flagged as UNSHELVED and needing the owner twice over (the
unshelving itself, and the quota decision taken on 11-23 about a feature he
then parked). 32 carried the correction that clustering is NOT pre-Vision. The
message restated that it carries no approval.

**Relayed 2026-10-07 to `kevin-backend-48`:** 13, 17, 18, 19, 20, 21 — sent as
one batch with the substance inline, since that session is in the other repo
and cannot read this file. 13 and 20 were flagged as the two that are wrong on
documents a carrier reads. The message restated that it carries no approval.

---

## 53 — Pricing-engine stability: measure the repeat rate, then cache comps and add a second vendor

**Status: NOT RELAYED.** Step 0 is a read-only measurement and needs nobody.
Steps 2 and 3 spend money — a second vendor contract, and a change to the
daily spend ceiling — so those need the owner **in your session**. Nothing
here is a go-ahead.

**Why.** The service banner reports degraded pricing most days. Observed on
the owner's live dashboard 2026-12-29. Rule 12b's two capacity codes
(`quota_exhausted`, the hourly vendor rate limit, and `budget_exhausted`, our
own daily spend cap) are firing on paying customers' work, not on edge cases.

**There is no stable vendor to switch to, so stop looking for one.** Google
sells no product-search API — Content API for Shopping is for merchants
publishing their own inventory, not for searching anyone else's prices. That
absence is the entire reason SerpApi and its peers exist, and every one of
them resells the same scraped surface with the same fragility. Stability has
to come from architecture.

### 0. Measure first — this one is free and gates the rest

Across the existing corpus, **what fraction of priced items share a normalised
make + model with another item?** One query, no build. It sizes everything
below: at a 10% repeat rate the cache is not worth writing, at 50% it is the
single biggest lever we have. The owner's own account alone holds 7,131 items
across 15 claims, and contents inventories repeat heavily — the same
dishwasher, the same 65-inch TV, claim after claim.

Report the number before building anything. Break it down by whether `model`
is present, since description-only rows will cache far worse.

### 1. A shared comp cache keyed by product identity

- **Key:** normalised `mfr` + `model`, falling back to a normalised
  description hash + `category` where no model exists.
- **Global across accounts, not per claim.** That is the whole win. A comp is
  a public retail price and carries no customer data, so there is nothing to
  leak between tenants — but confirm that reading before shipping it.
- **Store the selected listing's price AND its URL**, not just the number.
  Rule 10 says provenance is what the adjuster is owed and the Source Link is
  how they get it; a cached price with a dead link is worse than a fresh
  search. Carry `comp_sample_size` through unchanged — `null` stays `null`.
- **Age is already sanctioned.** Rule 10 deliberately says "a listing", never
  "a live listing", because links go stale over months and the claim is about
  what the price *is*. Suggest a 30-day TTL; the number is the owner's call.
- **Never cache a hand-priced line.** It has no comps and carries the
  adjuster's own `manual_source_url`.

⚠️ **One question this raises that only the owner can answer.** Rule 9c, as
amended 2026-12-03, charges the allowance when Kevin prices an item, and
justifies it on the grounds that "the API spend is already incurred" — which
is exactly why a file-priced import was made free. **A cache hit also runs
zero vendor searches.** Does it still charge? My reading is yes, and the
distinction is real: on a file-priced import the adjuster supplied the number,
whereas on a cache hit Kevin supplied it, from work Kevin paid for earlier.
Marginal cost is near zero; average cost is not. But that is a billing
decision, not an engineering one, and it should be settled deliberately now
rather than discovered in six months. Do not let a cache hit silently become
free.

### 2. A second vendor behind the first

Rule 10 states the vendor is internal and named on no customer-facing surface,
so adding or swapping one breaks nothing publicly.

- Fail over on 429, 5xx and timeout. **Do not fail over on an empty result** —
  no listings is a real answer, and retrying it against a second vendor just
  doubles the spend to learn the same thing.
- Per-vendor circuit breaker, so a dead vendor stops adding latency to every
  request instead of being retried forever.
- Record which vendor priced each line, internally. When one starts returning
  worse comps we want to be able to tell.

### 3. The daily cap is ours, and the trial shares it

`budget_exhausted` is our own ceiling, not the vendor's. If it fires daily on
paying work, it is sized for a smaller product than the one now running.

**Separate the trial pool from the paid pool.** As it stands a burst of trial
signups can throttle paying customers, which is exactly backwards. This may be
the cheapest single fix on the page.

### 4. The banner may be over-triggering

The same dashboard read showed the degraded banner up while reporting *"our
last 2 searches: 2 returned listings"* — a 100% success rate. Showing
disruption rather than hiding it is deliberate and correct, and the banner
should stay. But a warning that fires while searches are landing teaches
people to ignore it, which costs us the one time it matters. Check the
trigger's window and threshold.

---

## 52 — Volume tiers, and a $1 charge at signup

**Status: NOT RELAYED. Owner approval required IN YOUR SESSION.** This changes
billing — new Stripe prices, a new charge at signup, and the allowance every
account is sized by. Per this file's header, a go-ahead cannot be relayed, and
nothing here is one. The owner called the shape of it on 2026-12-29; he has to
confirm the money in your session before anything ships.

Full spec with the arithmetic: `TIER-PRICING-PLAN.md` at the frontend repo root.

**Why.** Measured on the owner's own live account, 2026-12-29: 15 open claims,
7,131 items. The median claim is 388 items, but the top two are 3,138 and 1,706
— 68% of everything produced. So:

> A single real claim is larger than Pro's entire monthly allowance.
> Hansen is 3,138 items against 2,000 — 1.57x a full month, in one claim.

Billed today, if those land in one month: Hansen alone $1,102.50, Hansen +
Sweetgum $2,382.00, all nine $4,082.25 — against COGS of $251 / $388 / $569.
The nearest competitor would bill the same nine claims $449.91, because their
unit is the claim and ours is the item.

`CREDIT_PRICE` is NOT the bug. $0.75 is 6x Pro's effective $0.125 on purpose,
so credits can never undercut a subscription, which is what makes them safe to
leave switched on during a trial. That reasoning holds and does not change.
The bug is that credits have become the price of a normal total-loss month
when they were built as an overflow valve.

### 1. Rollover — the primary change, and the one to build first

**Owner's call, 2026-12-29.** If only one thing in this ask ships, make it this
one: it removes most of the pain on its own and needs no new Stripe price.

> **Unused allowance carries forward, capped at 2x the plan's monthly
> allowance.**

| plan | monthly | may bank up to | ceiling in one month |
|---|---:|---:|---:|
| `pro` | 2,000 | 4,000 | **6,000** |
| `pro_plus` | 5,000 | 10,000 | 15,000 |
| `cat` | 9,000 | 18,000 | 27,000 |

This is close to free to give away. COGS is incurred when an item is produced,
not when a period closes — an unused item is pricing budget already collected
and never spent, so carrying it forward defers when margin is recognised
rather than handing anything over. The 2x cap is the only reason a cap exists.

Measured against the owner's account: one quiet month at his 388-item median
banks ~1,600. Next month's 2,000 plus that bank is 3,600, which covers Hansen
— the largest real claim he has — **on Pro, no upgrade, no credits.**

1. **Consumption order: current period, then bank, then credits, then 402.**
   The bank is a spike reserve and must not drain in a normal month. Same 402
   at the end; `consume()` gains a step, it does not change shape.
2. **No rollover while `billing_state` is `trial`.** The 250 is already a
   lifetime pool — there is nothing periodic to carry. Do not let a banked
   balance appear on a trial account.
3. **An upgrade keeps the bank** (already-paid items). **A downgrade caps it to
   the new plan's 2x ceiling at the next period**, and never claws back items
   already produced.
4. **Forfeited on cancellation** — not refundable, transferable, or cash.
5. `current_period()` currently snapshots `PLAN_INCLUDED_ITEMS[plan]` onto a
   fresh `billing_periods` row. Rollover means that row needs the carried
   balance too, and the carry has to be computed from the period that just
   closed rather than recomputed from history every read.
6. Rule 9c is untouched: charged the first time Kevin PRICES an item, once per
   item ever, already-priced items free, and **deleting an item still restores
   nothing — bank included.**

**Known trade, and it is intended:** this cannibalises credit revenue and tier
upgrades. The Hansen month drops from $1,102.50 to $249 for anyone carrying a
bank. Most accounts should never need a tier, which is the outcome the owner
wants, not a leak.

### 2. Two new plans

The design rule every number is chosen against: **no single claim may push a
customer into credits.**

| plan | price | included items / month |
|---|---:|---:|
| `trial` | $0 (plus the $1 below) | 250 **lifetime**, unchanged |
| `pro` | $249/mo | 2,000, unchanged |
| `pro_plus` *(new)* | $599/mo | 5,000 |
| `cat` *(new)* | $999/mo | 9,000 |
| `enterprise` | custom | negotiated |

What this needs:

1. Two rows in `PLAN_INCLUDED_ITEMS`, two Stripe recurring prices.
2. **Allowance stays keyed off `plan`, never `billing_state`.** Unchanged rule,
   restated because it is the one that has bitten before: live accounts sit at
   `plan: "pro", billing_state: "trial"`, and reading the state to size the
   pool would hand them 250 where the engine gives 2,000.
3. **Upgrade mid-cycle is prorated and tops the allowance up immediately.** The
   moment somebody needs a bigger tier is the moment they are mid-claim and
   stopped at a 402. A tier that arrives next period is worthless.
4. **Downgrade takes effect at the next period**, never retroactively, and
   never claws back items already produced.
5. Month to month, switchable both ways, no commitment. CAT work is seasonal.
6. `consume()` is untouched: allowance -> credits -> 402, same order, same
   $0.75. **There is still no post-pay overage and no `PRO_OVERAGE_PRICE`.**
7. Rule 9c as amended 2026-12-03 is untouched at every tier: the allowance is
   charged the first time Kevin PRICES an item, once per item ever, and an
   item that arrives already priced costs nothing. `would_truncate`,
   `would_drop` and `quota_allowance` keep counting chargeable rows only.

### 3. One dollar at signup

Owner, 2026-12-29: *"i don't want a free claim i want them to have some skin in
the game."*

The card is already collected and verified at signup — the anti-fraud step and
the `card_added` conversion event. **Charge it $1 instead of $0.** That is the
entire change.

- The trial is unchanged: **250 items, lifetime, no deadline, no expiry.**
- **Do not add `trial_period_days`, a countdown, or any day count.** A trial
  ends when the 250th item is produced and at no other moment.
- **Keep the 250 cap.** The $1 qualifies intent; it does not cap exposure. 250
  items is what holds a throwaway signup to ~$20 of API spend instead of ~$160.
  The two defences are additive — do not trade one for the other.
- It is **"$1 to start"**, never "$1 for your first claim." A claim is not a
  billing unit here and must not become one again; the second question that
  framing invites ("so what does claim two cost?") has no answer that is not a
  per-claim slope.
- Net is about $0.67 after processing. Nobody should model it as revenue.
- A refund of the $1 must not grant or revoke allowance.

### 4. What the frontend needs back

Mostly already there; confirming the shape rather than asking for new fields.

- `GET /v1/me` → the plan's included item count alongside `items_used` and
  `items_remaining`, so Billing can render "2,400 of 5,000" without a second
  table of constants on the client. If that number stays hardcoded in two
  places it will drift, the way the $0.20 overage did onto nine surfaces.
- While `billing_state` is `trial`, those two read **lifetime**, and no
  response may carry a renewal date beside them (BACKEND-PROMPTS 11).
- An endpoint or a field that says which plans this account may switch to, and
  what a mid-cycle upgrade would cost today. The UI wants to show the
  arithmetic at the 80% mark — *"Pro Plus is $599 for 5,000; the same overage
  in credits is $300"* — and must not compute a proration client-side.
- `402` keeps its current shape. The truncation contract (`truncated`,
  `dropped_count`) is untouched.

### 5. Not in scope

Storage tiering (500 GB, $19/mo per extra 500 GB) is unchanged. Estates stay
$249 each from the first. Done-for-you keeps its bands and its $750 minimum.
No per-seat anything, at any tier, ever.

---

## 51 — Promote a finished preview to a real export, without rebuilding it

**Why.** The owner hit this on 68 Sweetgum, 2026-12-23: build a packet, click
Preview, watch it build the same document a second time. The frontend half is
fixed (Export -> Preview now re-opens the file it just built, shipped
2026-12-23). The other direction cannot be fixed from here.

Preview -> Export still rebuilds, and must, because Export owes two things a
preview job does not have:

1. `exported_at` stamped. It is set as a side effect of a build and there is no
   other way to set it.
2. A shareable job. `POST /v1/claims/{id}/export/jobs/{job_id}/link` answers
   `409 preview`, so a preview's file can never be sent.

Both are bookkeeping. The bytes are already correct — `main.py` says so in its
own docstring: *"`?preview=true` returns the IDENTICAL document with NO side
effects ... the only difference is that nothing is recorded."* So an adjuster
who previews first — which is the order the button exists to encourage — pays
for a full second render of a file the server already has on disk.

**The ask.** A way to turn a finished preview job into a real export in place,
with no re-render. Shape is yours; the obvious one is

`POST /v1/claims/{id}/export/jobs/{job_id}/promote` -> the job, now
`preview: false`

doing exactly what the end of a real build does and nothing else: stamp
`exported_at` (first-write-wins, unchanged), flip the stored `preview` flag so
the share-link route stops refusing it, and leave `storage_path`, `filename`,
`size_bytes`, `finished_at` and `expires_at` as they are.

**Guards worth having.** `409` if the job is not `done`, if it is already
`preview: false`, or if the file has expired — the frontend will fall back to a
normal build on any of those, so a refusal is cheap and a wrong promote is not.
`404` if it is not the caller's job.

**What it is NOT.** Not a way to export without stamping, and not a way to
un-stamp. `exported_at` stays first-write-wins and irreversible.

**Worth saying plainly:** this is a cost and latency fix, not a correctness one.
Nothing is wrong today — the second build produces the right file. It just
charges an adjuster a multi-minute wait and a full packet render for a document
the server built minutes earlier and still holds.

---

## 50 — The client sample: generic descriptions, because 49 is repriceable in a minute

> **PARKED 2026-12-26, owner: "we can pause on the generic list. lets keep that as a
> future need but we actually don't need it now."** Do NOT start this and do NOT
> relay it. Nothing below is withdrawn or wrong — the reasoning still holds and the
> spec is finished — it is simply not wanted yet. The two things that were waiting on
> the owner stay unanswered and stay his: the vision-prompt change that would store a
> `generic_name`, and the cost of backfilling ~11k live lines. When it unparks, the
> counter-proposal never sent to the backend is: batch 100 descriptions per call
> (~110 calls, not 11,000), key the output by item id rather than position, and note
> that ONGOING cost is zero because the generic name rides the Vision call that
> already runs.
>
> **Ask 49 is unaffected and stays live.** The pricing-off PDF shipped on 2026-12-17
> and is in production; the Pricing toggle on screen 06 stays exactly as it is. The
> plan to replace it with a Client Sample button beside Preview is parked with this
> ask — no frontend change was ever made for it, so there is nothing to revert.

**Owner, 2026-12-18, and he is right:** the no-pricing PDF from ask 49 withholds
every number and still hands the reader *“KitchenAid 5.5 Quart Bowl-Lift Stand
Mixer, New in Box”* 940 times over. Feed that list to any LLM and the prices
come back in minutes — so the document protects nothing it was built to protect.
The descriptions are the asset, not the prices.

**The ask: `?audience=client`**, one parameter meaning one document, on
`GET /v1/claims/{id}/export?format=pdf`, on `GET /p/{token}/export`, and as
`"audience": "client"` on `POST …/export/jobs`. It implies everything 49 does
(no per-line money, no Source Link, no `exported_at` stamp) and adds:

- **Columns kept:** `#` and a generic Description. That is all.
- **Columns dropped** on top of 49's: **Make/MFR**, **Model #**, **Age**, and
  **Qty**. Qty goes because the item total below carries the scale, and a line
  reading “4” beside “Picture frame” is a shopping list.
- **Every line, every page.** This is not a sample of the inventory — all 940
  lines print. “Sample” is about the detail, not the extent.
- **A count line:** “940 lines · 1,486 items” (lines, then the sum of
  quantity). It is the scale of the work, and it is what the quantity column
  stops saying.
- **Letterhead ON by default** — unlike 49's carrier case, this one is going to
  a client and the firm's name is the point.
- **Filename** `<claim>-client-sample.pdf`, and **`X-Export-Audience`**
  CORS-exposed, for the same refuse-before-saving check 49 needed: the client
  will not write a file it cannot confirm.

**THE GENERIC DESCRIPTION IS THE WHOLE ASK — and it is not string-stripping.**
The owner's examples:

| stored | printed |
|---|---|
| KitchenAid 5.5 Quart Bowl-Lift Stand Mixer, New in Box | Stand mixer |
| Ashley Furniture Black Bonded-Leather Power Reclining Sectional Sofa | Sectional sofa |
| Hitachi LE19S314 19-Inch LED Flat-Panel Television | Television |
| Lenox Porcelain Pierced Snowflake Photo Charm Ornament, New in Box | Christmas ornament |
| Danbury Mint Shirley Temple 'Dimples' Porcelain Collector Doll | Collector doll |

Note row 4: **“Christmas ornament” is not a substring of the stored
description.** Removing the `mfr` and `model` and trimming adjectives gets
“Porcelain Pierced Snowflake Photo Charm Ornament”, which is still a search
query. The target is the head noun plus at most one qualifier — what you would
call it pointing at it across the room.

**Proposed: store it, never generate it at export time.**

1. A **`generic_name`** column on the item, written at identification from the
   SAME Vision response that already names the thing — no second call, no
   per-export cost.
2. **Backfilled** for existing claims in one pass.
3. **Fallback when null: the content class label** (“Small appliance”), which
   every line already has. Never blank, never the full description.
4. **Stored, so it is stable.** Two exports of one claim must read identically;
   a per-export generation would quietly reword a document the client already
   has, and the second copy would look like a different inventory.

**One failure mode worth naming in the prompt:** some items ARE their brand.
“Xbox”, “Roomba”, “Keurig”, “iPhone” and “Blu-ray” are how people say games
console, robot vacuum, coffee maker, smartphone and disc player — and a generic
name that keeps them has leaked the brand while looking like it did its job. The
rule is the category word, not the word in common use.

**Totals at the bottom: ALL FIVE, exact — owner's decision 2026-12-18.**
Extended Cost, Sales Tax, RCV + Tax, $ Depreciation and ACV, the same block
every other Kevin document ends with, and the real figures rather than a
rounded headline. He took it against ACV-alone with the gap argument put to him
(printing replacement cost beside ACV shows a client the difference and invites
a conversation about the fee), so do not trim it: one block, every document,
whatever the audience. The **count line** sits above it — “940 lines · 1,486
items” — and is the only place scale is stated now that Qty is gone.

---

## 49 — The PDF needs a pricing-off mode, and `?pricing=false` must not fail open

**DONE — live on prod 2026-12-17 (`a33f954`, web + 4 workers), and WIRED the
same day.** The contract shipped as asked: `?pricing=false` on the claim export,
the share-link download and the job body; `X-Export-Pricing: on | off` on EVERY
export whatever the format, CORS-exposed, answering `on` for a misspelt or
dropped param, which is what the refuse check needed; the
`-no-pricing` filename (`-photo-packet-no-pricing.pdf` for a packet); the
withheld-pricing line in the page header; `422` on `xlsx`/`xactcontents`; the
job view echoing `pricing`, reading `true` for older jobs. Two things beyond the
ask: the plain worksheet now prints **portrait**, and **`pricing=false` does not
stamp `exported_at`** — a good-faith copy is not the Proof of Loss — so the UI
copy says it does not file the claim. `X-Export-Letterhead` was also sent but
never CORS-exposed; it is readable now too, though nothing reads it yet.


**Owner, 2026-12-17:** he wants a **Pricing** checkbox on the PDF export, ticked
by default. Unticked, it produces a copy with **no per-line pricing — just the
final amount** — to send a client as a show of good faith before they pay; the
full file goes out once they do. This is his own working pattern as a
liquidator, not a hypothetical.

**The ask, in three places** (the share-link download takes the same parameters
as the claim export, so it needs it too):

- `GET /v1/claims/{id}/export?format=pdf&pricing=false`
- `POST /v1/claims/{id}/export/jobs` with `"pricing": false`
- `GET /p/{token}/export?format=pdf&pricing=false`

**Columns suppressed:** Unit Cost · Extended Cost · Sales Tax · RCV + Tax ·
% Depreciation · $ Depreciation · ACV · **Source Link** (a comp link is a price
one click away, so it goes with the rest). **Kept:** `#` · Room/Area · Qty ·
Description · Make/MFR · Model # · Content Class (PCS code) · Age. With eight of
sixteen columns gone the page could print **portrait**, which would read much
better than a landscape sheet of empty cells — your call.

**Totals row: UNCHANGED — all five, owner's decision 2026-12-17.** Extended
Cost, Sales Tax, RCV + Tax, $ Depreciation and ACV all print exactly as the full
PDF prints them. Only the PER-LINE money is blanked. He was shown the one-figure
and two-figure variants and took the full row deliberately, so do not trim it to
a single “final amount”: the document is meant to state the claim's value in the
same words the real file does, and only withhold the itemisation. The known
consequence was put to him and accepted — a reader can divide a total by the line
count for an average, but no individual line is recoverable.

**THE RESPONSE HEADER IS THE POINT, NOT THE FLAG.** `GET …/export` **silently
drops an undeclared param** — FRONTEND.md says so in as many words, under
`X-Export-Contents`. So a frontend that shipped this toggle before you shipped
the parameter would **fail open**: the adjuster unticks Pricing, the server
ignores it, and he hands a client a PDF he believes is blank with every unit
cost, comp link and ACV on it. That is the worst failure this feature has, and
it is silent on both ends.

So please answer **`X-Export-Pricing: on | off`**, CORS-exposed, exactly like
`X-Export-Contents` — what was actually built, not what was asked for. The
client can then verify before handing the file over and refuse one that came
back `on`. Until that header exists the frontend will not ship the control at
all. (`POST …/export/jobs` already `422`s an unknown field, so only the `GET`
is exposed; the job record should also echo `pricing` alongside
`letterhead` / `sort` / `preview`.)

**Filename must differ** — `<claim>-inventory-no-pricing.pdf`. Two files called
`<claim>-inventory.pdf` in a downloads folder is how the wrong one gets emailed.

**A short line in the page header** saying itemized pricing is withheld, so the
document cannot be mistaken for an inventory that priced at nothing. This is not
the valuation disclaimer — rule 17 keeps that in the Terms, and this is a
statement about the document, not about the valuation.

**`.xlsx` is deliberately NOT included.** That file exists to be ingested by
XactContents; a price-blank one imports an inventory worth nothing. Please
`422` if `pricing=false` arrives with `format=xlsx` or `format=xactcontents`
rather than honouring it.

## 40. Allowance is charged the first time KEVIN prices an item, not on creation

**DECIDED 2026-12-03, owner: "do the first price one, free imports."**

### What is wrong today

Measured on prod, two 500-row previews on the owner's own account:

| preview | `estimated_searches` | allowance |
|---|---|---|
| 500 rows carrying their own `rcv` | **0** | `would_drop: 102` |
| 500 rows unpriced | **1000** | `would_drop: 102` |

Identical. A file-priced row costs no Vision call and no vendor search — the
response says so itself — and is charged at the same rate as one that costs
two searches.

That contradicts the justification the counter is built on. Rule 9c: the
counter records items produced *"since the API spend is already incurred."*
On a hand-priced import none is.

### The rule

**An item consumes allowance the first time Kevin prices it.**

- Created already priced (`rcv` on `/items/bulk`, a receipt line, an adjuster
  typing into the worksheet) → **no allowance**. Kevin did not produce the
  number; it transcribed one.
- Created for Kevin to price (a photo, an unpriced import row) → **allowance
  at creation**, as now.
- A line that was free, then sent through **Edit & re-price** → **allowance at
  that moment.** This half is not optional. Without it the gap simply moves:
  import 10,000 priced rows free, re-price them all, and the searches are free
  too.
- Charged **once per item, ever.** A second re-price of an item already
  charged is free — it is the same line, and an adjuster sharpening a
  description to get a better comp must not be billed per attempt. A `bool`
  on the item is enough; it never resets, including when the line is deleted
  (rule 9c: the counter is append-only and deleting does not refund).

One sentence it has to survive: *"You are charged for items Kevin prices."*

### What this changes in the payloads

- `/items/bulk/preview` — `would_truncate` / `would_drop` / `quota_allowance`
  must count only the rows that would be charged, i.e. exclude `file_priced`.
  On the owner's 697-row Hansen list, 683 are file-priced, so the honest
  answer is almost certainly no truncation at all.
- `/items/bulk` — same, on the real run.
- The re-price endpoint needs to consume, and to 402 when the pool is empty,
  the same way `consume()` already does.

### Frontend: nothing to change, deliberately

Our surfaces render your numbers rather than computing them (rule 20), so the
moment the counter changes the import preview is correct with no deploy from
us. **No copy of ours currently claims a file-priced row costs allowance**, so
nothing is wrong on screen today either — it is only stingier than it needs to
be. The one thing we will want once it lands is a line on the import preview
saying the priced rows are free; tell us when it is live and we will add it.

### Worth saying back to the owner if you disagree

He weighed this against leaving it as-is and against a reduced rate, and
picked this deliberately: the allowance covers marginal cost, a transcribed
price has none, and importing your own history free is the migration story.
If the counter cannot express "charge once, at first pricing" without a
schema change you are not happy with, say so rather than approximating it —
an allowance that is wrong in the customer's favour sometimes and against it
other times is worse than the flat rule we have now.

---

## 39. A headerless CSV silently loses its first item

**Status:** measured on prod 2026-12-03, `POST /v1/claims/{id}/items/parse`.

A two-line CSV with no header row came back:

```
row_count: 1
headers:  ["", "Garage", "1", "Dehumidifier", "", "", "167.99", … ]
rows[0]:  ["", "Garage", "1", "Fan - Tower",  "", "", "64.98",  … ]
```

The parser takes row 1 as the header unconditionally and says nothing when
there wasn't one. **On the owner's 697-row total-loss list that is one real
item gone, with nothing on screen to notice it** — the worst shape a bug can
take on an inventory, because the adjuster's own count is the only check and
nobody counts 697 rows twice.

### The ask

**Detect a headerless file and say so in the response** — don't guess silently
either way. A flag on the parse ack is enough; we will put it on screen:

- `header_row: true | false` (or `header_looks_like_data: true`), and when
  there is no header, **return all N rows** rather than N−1.

Same test we now use client-side, if it helps: a header row carries labels,
not values. One cell that is plainly a value — a bare number, money, a
percentage or a URL — means row 1 is data. `Qty` and `2024 cost` have letters
in them and do not trip it.

Shipped on our side meanwhile (`9bacf7b`): an error Alert naming the row that
went, so it is visible today. It only warns — recovering the row would mean
the frontend inventing a line the server never parsed, and it is the
adjuster's list (rule 24d). **Please don't treat our warning as the fix**:
it fires on a heuristic over a row we were handed by accident, and a file
whose real header happens to be numeric would still lose a row with no
warning at all.

### While you are in there

`suggested_mapping` came back `{}` for this file, which is right — there were
no names to match. Worth confirming it also returns `{}` rather than matching
against the accidental header values once the flag above exists.

---

## 38. The reader filed "(Unshipped)" invoice rows as purchased items

**Status:** found by the backend 2026-12-03 on `shada-contents-list`, while
confirming 37. Three lines are marked **"(Unshipped)"** on the source
invoices:

| Line | Item | Pre-tax | Ticket |
|---|---|---|---|
| 6 | PROX wheel case | $246.49 | OR101-9748-01 — $596.94 still due |
| 7 | Pioneer DDJ-XP2 | $303.05 | OR101-9748-01 |
| 2 | ODY flight case | $356.36 | 101-08664 — $0.00 sale, likely a swap for line 1's case |

So the claim may carry **up to $905.90 pre-tax** for items the invoices do
not show were delivered. Nobody has touched the lines.

### It is a question to ask, not an amount to strike

**An invoice is a snapshot at purchase; the loss is later.** "(Unshipped)"
on a ticket dated months before a fire very often means the item arrived the
following week — backordered gear on a DJ inventory especially. The paperwork
cannot settle it and neither can we; only the insured can. Line 2 is softer
still: a $0.00 sale reads like a warranty swap for line 1's case, in which
case the item is real and the price is what it would cost to replace.

So the behaviour is **flag, never drop** — the same rule this product already
applies everywhere it reads a document it did not write. Rule 24(d): a
`likely_heading` row is pre-selected for removal, never auto-dropped. §5e: an
unreadable receipt item is flagged `needs_manual`, never guessed. Rule 21: a
failed photo is never silently dropped.

### Agreed shape (backend, 2026-12-03 — field name still to come)

1. The line is **still created**, with its price.
2. It is marked by a flag **the reader emits**, not one we infer from text.
3. The wording states **what the document said** — *"The invoice marks this
   item unshipped"* — never what it means (*"not delivered"*). The first is a
   fact about the paperwork; the second is a conclusion only the insured can
   supply.
4. It shows on the **worksheet row**, where the adjuster is working, and is
   kept in the **audit trail** — "why is this line on the claim" is exactly
   what a carrier asks later.

They will send the field name before building. Nothing to render until then.

### Why this raises 37

A reader that occasionally files a row the invoice qualifies is the argument
for putting the receipt **on the export**. The item drawer already opens a PDF
receipt (`isPdfUrl` → `ReceiptPdfTile`), so a line's evidence is reachable in
the product today; the carrier-facing document is where it is missing, and the
document is where a careful second reading happens. 37 stops being provenance
polish and becomes the check that catches this class of error.

### And it corrects a flag of ours

The ⚠ under 37 asked whether shada was hit by **36**. It is not. The invoices
are itemized with per-unit prices printed before tax, every filed `rcv`
matches one, and the $387.54 that appeared on two lines is simply
$356.36 + 8.75% on two cases that cost the same. No correction needed on that
claim for 36.

---

## 37. The photo export drops the receipt — and the receipt IS the source

**Status:** new, 2026-12-03. Owner, looking at a photo export of a
receipt-built claim where every tile read **"Photo unavailable"**:

> *"if we upload a receipt we need to show it on photo export not photo
> unavailable, it eliminates the source of truth, since we aren't also
> including a source link for these items"*

**He is right, and the second clause is the whole argument.** This is not a
cosmetic gap. `FRONTEND.md` §5e is explicit that a receipt line carries
`valuation_basis: "receipt"`, `alternative_sources: []` and **no Source
Link** — *"the receipt image is the source"*. On every other line the Source
Link answers "where did this number come from". On a receipt line the only
answer is the image. Leave it out of the photo export and the document says a
PROX XS-RANEFOUR case is worth $387.54 and offers nothing at all for why —
on a file that goes to a carrier.

### What we think is happening

`photo_packet.fetch_prints` → `_print_from_bytes` opens the stored bytes with
`PIL.Image.open`, and **PIL cannot decode a PDF.** The decode raises, the
helper returns `None`, and `export.py` prints the "Photo unavailable" cell.
A receipt is very often a PDF — §5e says so itself, and the frontend carries
`ReceiptPdfTile` and `isPdfUrl` precisely because a signed receipt URL serves
`application/pdf`.

The same root cause bit us one layer up today: the processing feed rendered a
PDF receipt into an `<img>` and drew the browser's broken-image glyph. We
fixed our side (`a685b59`) — it now shows the Kevin mark — but a placeholder
is the right answer for a 36px feed tile and the WRONG answer for a
carrier-facing export, where the page exists to show the evidence.

**Please confirm the cause before building.** The claim is
receipt-built and we cannot see the stored files. If the receipts were JPEGs
and PIL decoded them fine, the fault is elsewhere — the photos are clearly
being FOUND (each line got a tile and a caption), so whatever failed happened
at decode or download, not at selection.

### The ask

**Render a PDF receipt into the photo export.** First page at the tile's
size is enough — nobody needs page 2 of an order confirmation in a grid, and
a one-page render keeps the existing `Print` shape so nothing downstream
changes. `pypdf` is already a dependency for `/items/parse`, though it does
not rasterise; `pdf2image`/`poppler` or PyMuPDF would, and which one you want
to take on is yours to judge.

If rasterising is too much to carry, the fallback that still satisfies the
owner's point is **a cell that names the receipt and its store and date**
rather than "Photo unavailable" — e.g. *"Receipt · Amazon · 11/03/2024"* —
so the document at least states that evidence exists and what it is. That is
worse than the image and much better than a blank grey box that reads as a
missing file.

**CONFIRMED on prod, 2026-12-03.** The claim is `shada-contents-list`. All 8
of its receipt lines store their receipt as a `.pdf`, `photo_packet.prepare`
opens the bytes with `PIL.Image.open`, the decode fails, and `export.py:925`
prints the placeholder. Selection was never the problem.

**Their plan, not yet built and needing the owner:** rasterise page 1 with
**pypdfium2** — Apache/BSD, a pip wheel with PDFium bundled, no system
packages. They ruled out PyMuPDF (AGPL, wrong for a paid SaaS) and pdf2image
(needs poppler in the Docker image). A PDF that still will not render gets a
named cell ("Receipt · PDF"); the placeholder splits three ways — "No photo
on this line" where there genuinely is none, "Photo could not be loaded"
where a file exists and failed — and `contents=photos` with nothing
renderable refuses instead of printing a page of grey boxes. Good plan;
nothing to push back on.

### ⚠ AND THIS CLAIM HAS A TAX RATE — check it against prompt 36

Their confirmation carried a number worth stopping on: *"line 1 is the PROX
XS-RANEFOUR, rcv $356.36, which is $387.54 with 8.75% tax."*

`hansen-contents-1` escaped prompt 36's double count ONLY because its tax
rate is NULL. `shada-contents-list` has one. And it was **not** in the scope
check that cleared the other receipt claims — it was uploaded the same day,
after that check ran.

If those 8 lines are single-item order cards, then by the behaviour confirmed
on Hansen, $356.36 is the printed **Order total** (tax in, shipping in,
discounts off), taxed again to $387.54. If it is already tax-inclusive, the
true pre-tax unit is **$327.69** and the line is **$31.18 over**.

Second signal, from the owner's own screenshot of that claim: `PROX
XS-RANEFOUR WLTBL LED CAS` and `ODY FZGSRANE4GTM FLIGHT CASE` both read
**$387.54**. Two different products at an identical figure could be
coincidence — or one two-item order whose total was filed onto both lines,
which double-counts the order rather than splitting it.

Not asserted; asked. They have the stored PDFs and we do not. What makes it
matter more than Hansen: the owner is ACTIVELY WORKING this claim — he
exported it today, which is how 37 was found — and he has ruled Hansen
untouchable, so shada is the only receipt claim where a correction would
still be wanted. If it is affected, "fix the reader" and "correct the lines"
stop being parkable and go to him together.

### Two smaller things on the same page

- **"Photo unavailable" is the wrong words even when it is right.** It reads
  as a Kevin failure. For a line that never had a photograph, *"No photo on
  this line"* is what is true.
- **`contents=photos` 409s when no line has a photo.** A claim built entirely
  from PDF receipts has photos linked but none renderable, so it builds a PDF
  of grey boxes rather than refusing. Whatever you do above, that case should
  end in either a real document or an honest refusal, not this.

---

## 36. An order total filed as `rcv` is taxed twice — LIVE, on the Hansen claim

**Status: CONFIRMED by the backend the same day, and narrower than this prompt
first claimed.** The fix needs the owner — it changes a reader prompt — and
so does correcting the 274 existing lines. Nothing has been changed.

**What they verified, against the stored card images on `hansen-contents-1`:**

- **It is real.** Line 1 (Easy-Off) is filed at $2.81 and the card prints
  *"$2.81 Order total"*. Line 6 (HALLS) is filed at $10.31 against
  *"$10.31 Order total"*. The reader files the order total verbatim as the
  unit price.
- **CORRECTION to this prompt: the error is not one-directional, and "always
  ~8.6% over" was wrong.** The order total carries tax and shipping **and has
  discounts already taken off**, so a filed price can be too LOW as well as
  too high — $2.81 for a 32 oz Easy-Off is below its regular price. Only 14%
  of the 274 priced lines end in retail cents (.99/.97/.49/.00), which fits
  tax-inclusive totals. The contract asks for the **regular** unit price
  (§5e: discounts and sale prices are never applied), so the figure misses on
  three counts at once, not one.
- **CORRECTION: nothing is being double-taxed today.** `hansen-contents-1` has
  **no tax rate set (NULL)**, so the worksheet adds nothing on top. **This
  makes it a landmine rather than a non-issue** — CLAUDE.md has the loss ZIP
  resolving the rate, so the day a rate lands on that claim the double count
  appears retroactively across all 405 lines, with no edit to blame it on.
- **Scope: one claim.** `hansen-contents-1` (405 lines, all Amazon
  order-history cards, uploaded 12-03) is the affected one. `68-sweetgum-ln`
  (46 lines, itemized Home Depot receipts — *"3-STEP PRO STEP STOOL 69.97"*)
  and `hansen-contents` (49 lines, itemized retail orders) carry real unit
  prices. Whether `hansen-contents-1` was ever **exported** is unchecked, and
  that is the question that matters most.

**Their proposed fix:** the reader prompt already says a total is never an
item; on a one-item card the order total is the only price there and the model
files it anyway. So flag it (`receipt_unreadable`) rather than file it — which
means a reader-prompt or schema change, and that needs the owner.

**DECIDED 2026-12-03, owner: “we aren't touching hansen.”** The 274 existing
lines stay as they are — no re-flagging, no clearing, no backfill. That closes
the correction question; it does NOT close the reader fix, which is a separate
decision still sitting with him (their open item 42). Note what the decision
leaves standing: the claim has a **NULL tax rate**, so nothing is double-taxed
today, and the day a rate lands on it the double count appears across all 405
lines. If that claim is ever going to be exported to a carrier, that is the
moment to revisit this.

Original ask, 2026-12-03. **Found in the backend's reply to prompt 34, where it
appears as an aside**, and it is not an aside. Raised with them the same hour.

Their words, reporting on `hansen-contents-1` (327 Amazon order-history
cards): *"A one-item card files the order total, which likely includes tax."*

### Why that is a double-count, not a rounding question

The money contract is explicit in both directions:

- `FRONTEND.md` §5e, receipts: *"`rcv` — the **regular unit price**.
  Discounts, coupons and sale prices are never applied; **tax/subtotal/payment
  rows are never lines**."*
- `FRONTEND.md` §5 money chain: `rcv` is **per-unit, pre-tax**; the worksheet
  then derives `tax = rcv × quantity × tax_rate` and
  `rcv_total_incl = rcv × quantity + tax`.

An Amazon order-history card's **order total is not a unit price.** It is a
line total that already contains sales tax, and usually shipping. Filing it as
`rcv` means the worksheet adds tax to a figure that already holds tax, and
then `depreciation_amount = rcv_total_incl × depreciation_pct` depreciates the
inflated number, so **ACV is overstated too**. Every column downstream of it
is wrong, including the ones that go into the .xlsx a carrier reads.

At Suffolk County's 8.625%, a $100 pre-tax purchase reads $108.63 as the unit
cost and $118.00 as RCV + Tax — roughly **8.6% over, on every one-item
card**. Shipping pushes it further, and shipping is not replacement cost at
all.

### Why it is urgent rather than tidy

`hansen-contents-1` is **live right now** and holds 327 cards producing 405
lines. 43 of those orders are multi-item (120 lines, correctly flagged because
the card carries no per-item price). That leaves roughly **284 one-item cards
— 284 lines, each likely carrying embedded tax into a tax-exclusive field.**
This is an adjuster's real claim, not a fixture, and the error is invisible on
screen: the number looks like a price because it is a price, just the wrong
one.

### What we are asking for

1. **Confirm or refute it on that data.** You have the claim and the parser;
   we have neither. "Likely" is the part that needs settling. If a one-item
   card's total is being filed verbatim, say so and say since when — the
   claims already exported matter more than the ones still open.
2. **Strip tax and shipping before filing `rcv`.** An order card usually
   breaks them out; where it does not, the honest move is the one the contract
   already prescribes for an unreadable figure — flag the line
   `needs_manual` / `receipt_unreadable` rather than file a number known to be
   wrong (§5e: *"Unreadable = flagged, never guessed"*).
3. **Say whether lines already created are being corrected**, and how. If a
   backfill is involved that is the owner's call, in your session, not ours.

### Not asked for

A frontend workaround. We cannot tell a tax-inclusive price from a
tax-exclusive one by looking at it, and a UI that guessed would be inventing
valuation (rule 20). This is a parser fix.

---

## 35. `/items/parse` takes a PDF, and real inventories arrive as photographs

**Status: RELAYED 2026-12-03, logged by the backend as open item 41.**
Nothing built; needs the owner's go-ahead in their session, and it depends
on 28. They have accepted the shape: a value column maps to `rcv` only on a
*replacement* heading, and subtotals get flagged.

**CONFIRMED BY THE OWNER 2026-12-03 as a requirement, not a question** — *"will inventories be read through image
files as well since we often get pics of inventories like this"*. It is how
the documents arrive.

The owner photographed a signed **Furniture Replacement Value Statement** — a
one-page-per-side document from a retired furniture maker, listing 15 custom
pieces room by room (LAUNDRY ROOM, PLAY ROOM, KITCHEN, MASTER SUITE, BEDROOM
#2, BEDROOM #3), each with an item number, a full build description and an
estimated replacement value, with room subtotals and a $66,750.00 total — and
dropped the two JPGs into **Add receipts**. Both came back *"Not a receipt,
nothing added"*. He asked: *"can we not pick up those different line items and
add them each as a line item? we did that on homedepot receipts for past
claim."*

**The reader was right to decline it**, and we are not asking you to change
that. A Home Depot receipt is a purchase — a store, a date, a price somebody
paid. A replacement-value statement is an estimate prepared for the claim, and
filing its figures as purchase prices would record somebody's opinion of value
as a thing the insured paid. The document says so itself: *"not an independent
appraisal or a record of amounts previously paid."*

**The problem is that the right door only opens for files nobody has.** This
document is exactly what rule 24's written-import path is for — a described
item prices like a photographed one, a written row already IS a line item —
but `POST /v1/claims/{id}/items/parse` accepts `.pdf`, `.csv`, `.xlsx`, `.xls`
and answers `415` to anything else. What an adjuster is actually handed is
paper: a contractor's statement, an insured's handwritten room list, a prior
carrier's printout. They photograph it with the same phone they shoot the
contents with. There is no step in their day where it becomes a PDF.

### The ask

**Accept image input on `/items/parse`** — `.jpg`, `.png`, `.heic`, one or
more pages — and return the same `ParseResponse` shape, so the whole mapping
→ preview → import flow is unchanged and the frontend adds a file filter and
nothing else.

Specifics worth settling in your answer:

1. **Multi-page.** This document was two photographs of two sides. Either take
   several files in one `parse` call and return one row set, or tell us to
   call `parse` per image and concatenate client-side — but say which, because
   a table that continues across a page break (BEDROOM #2's header is on page
   1 and its rows are on page 2) parses differently depending on the answer.
2. **`format`** currently enumerates `pdf | csv | xlsx | xls`. Presumably
   `image`, but it is a public field and we will render whatever you pick.
3. **`likely_heading` matters more here, not less.** This page is nothing but
   section headings — six room names and six "Room subtotal" rows, plus a
   "TOTAL ESTIMATED REPLACEMENT VALUE" line. The subtotals are the dangerous
   ones: unlike a bare heading they carry a dollar figure, so a parser that
   misses them files $3,900 twice. Flag all of them; we pre-select them for
   removal and the adjuster confirms (rule 24d).
4. **The value column lands as the price — that is already asked for in
   prompt 28, and the owner has now said it twice.** 2026-12-03: *"if we list
   an inventory and it has a price I don't want it to go to manual I want the
   price added... if we can pick up qty, description, make model, why would we
   upload all of that and then drop price for no reason."* There is no good
   answer to that question. **Ship 28 and this document works the day images
   parse**; the frontend side is built and committed, and degrades to a plain
   explanation until 28 lands.

   One wrinkle that 28 does not cover, because 28 was written about the
   adjuster's OWN file. A third party's column heading has to be read before
   it is trusted as an RCV:

   - *"Estimated replacement value"* — this document — **is** an RCV. New
     replacement cost, which is what rule 11 asks for.
   - *"Purchase price" / "Amount paid" / "Original cost"* is **not**. It is
     what the item cost years ago, and filing it as an RCV under-reserves the
     claim against the insured.

   So `suggested_mapping` should map a value column only when the heading says
   replacement, and leave an ambiguous one unmapped for the adjuster to place
   — which is already how partial mapping is meant to behave (rule 24b). The
   frontend shows the column's meaning at the mapping step either way; what we
   need from you is that a bare *"Value"* or *"Cost"* is NOT guessed into
   `rcv`.
5. **Cost and failure.** OCR on a phone photo of a printed table is the easy
   case, but a handwritten list is not. If confidence is low we would rather
   have rows flagged than dropped, same as everywhere else (rule 21).

6. **THE IMAGE PATH MUST EMIT A PRICE COLUMN — and today's PDF path cannot,
   which 28 and 35 together would otherwise still fail to deliver.** Added
   2026-12-03 after reading `services/inventory_import.py`. `parse_pdf`
   returns a FIXED four-column shape:

   ```python
   "headers": ["description", "room", "quantity", "category"],
   "suggested_mapping": {"description": 0, "room": 1, "quantity": 2, "category": 3},
   ```

   There is no price column in it at all, and a dollar amount at the end of a
   line is swept into the description by `_LEADING_JUNK`/`_split_room`. So
   even with 28 shipped and images accepted, a photographed priced inventory
   would arrive with its prices inside the description text and nothing to
   map. The two asks have to meet: **the image parser must return the value
   column as its own column** (and ideally `parse_pdf` should too, since a
   priced PDF inventory has exactly the same problem today).

   Two more things we hit in the same read, both relevant to this document:

   - `_NUMBERED_ROW` is `^(\d+)\s+(.*)$`. The Craftmaster statement numbers
     one row **`6–7`** — an en-dash range for two identical night tables
     priced together at $7,000 — which will not match. A range needs either
     to parse as quantity 2, or to be flagged; silently dropping it loses
     $7,000 of property.
   - `MAX_PARSE_ROWS` applies, and a room-subtotal row looks like a numbered
     row to nothing and like a heading to `_is_heading` only by luck. See q3.

### Why a PDF is not the workaround we assumed

The owner asked the obvious question: *"so if change the image inventory to
pdf and upload will it pull all the items and the price"*. **No**, and the
reason is worth recording so nobody suggests it again: `parse_pdf` reads the
text layer with `pypdf.extract_text()`. **There is no OCR anywhere in that
path.** Converting a photograph to a PDF only changes the wrapper — the
page still has no text layer, `extract_text()` returns nothing, no line
matches `_NUMBERED_ROW`, and the file comes back `422 unreadable or no rows`.

So "export it as a PDF" is not a workaround for a photographed inventory, and
image support is not a convenience on top of a path that already works. It is
the only path there will ever be for a document that arrives on paper.

### What we have done in the meantime

The Add receipts screen now says, when a file comes back `not_a_receipt`, that
a written inventory or replacement-value statement belongs in **Import a
written inventory**, and that it takes a PDF, CSV or spreadsheet. That turns a
dead end into a detour, which is better than nothing and worse than reading
the photograph.

The price half is built and shipped on our side (commit `01e897a`): the
mapping step offers **Unit cost** and **Source link**, a priced row is counted
out of the search estimate, `0.00` is treated as "no price" so a re-imported
Kevin export cannot file every unpriced line at zero, and a `422` naming those
fields is explained rather than printed. It is waiting on 28 alone.

---

## 34. A multi-item receipt mostly lands in manual — and that is the feature

**Status: ANSWERED 2026-12-03 from real data — the premise was wrong, and
the owner's routing rule should be withdrawn.** Logged as backend open item
40; the fix is not built and needs him.

**It is candidate 2, not 1 or 3.** Measured on `hansen-contents-1`, 327 Amazon
order-history cards:

- The reader returned **every product line** — 405 lines from 327 cards, **0
  failed**. Nothing is being missed (candidate 1 is out) and the descriptions
  are good enough (candidate 3 is out).
- It flagged **120 lines across 43 multi-item orders** because an order-history
  card prints only the **ORDER total, with no per-item price.** There is no
  number to file, so flagging is correct.
- 11 more were $0 or gift-card orders.

So *"receipts sends most to manual"* is a **source-document limitation, not a
missed read** — the information is not on the page. That matters because the
owner's conclusion (*"multi items per order have to run through image, not
receipt"*) was drawn from the opposite premise.

**And the photo path does not fix it.** Rule 1 caps that path at one item per
photo, so a card listing four items yields at most one line — fewer than the
four flagged lines receipts already produced. It also costs ~$0.08 an item
against the allowance, where receipt lines are free, and it throws away the
purchase date.

**Backend's fix on offer (not approved):** search-price the flagged card items
but **keep the purchase date for age.** That beats the photo path on every
axis — same comp search, four lines instead of one, and an age the photo path
cannot know. It spends vendor budget on lines that are currently free, which
is the trade for the owner to weigh.

Still unmeasured: Walmart online vs in-store. The `items_seen` vs `usable`
return is noted but not built.

**A one-item card files the order total, which likely includes tax** — see
prompt **36**, which that sentence caused.

Original ask, 2026-12-03. Owner, testing the two intake paths against the
same purchases: *"images works better for multi item purchases because it
finds each item, receipts has issues and sends most to manual"*, and then
*"multi items per order have to run through image, not receipt."*

**That second sentence is a workaround being promoted to a rule, which is why
this ask exists.** It is a fair reading of today's behaviour and the owner is
entitled to route around a defect. But it inverts what the receipts path is
for, and the cost of leaving it standing is higher than it looks.

### Why routing multi-item receipts to the photo path is a bad trade

- **A receipt's price is the best provenance we will ever have for that
  item.** It is what the insured actually paid, printed, dated. The photo
  path throws it away and searches for a comp instead. We would be replacing
  a fact with an estimate.
- **Rule 1 caps the photo path at one item per photo.** A receipt listing
  eleven items photographed as one image yields at most ONE line. To get
  eleven you would need eleven photographs of items the insured no longer
  has — which is the exact situation receipts exist to answer.
- **It costs money.** Receipt lines are free and never count against the
  plan; photo lines cost ~$0.08 each and consume the allowance (rule 9).
  Telling adjusters to use the photo path bills them for the privilege of
  avoiding a bug.
- **It makes our own guidance wrong.** The new step-03 chooser tells the
  adjuster that receipts mean *"the printed price becomes the price, nothing
  is searched"*, and the Add receipts page promises every item on each
  receipt becomes a line. If a multi-item receipt mostly lands in manual, we
  are routing people into a disappointment we wrote the signpost for.

### What we need from you

**How is a multi-item receipt expected to behave, and what is actually
happening?** `read_receipt_task` produces N lines per receipt and marks some
`flagged`, so multiple items per receipt is clearly the intent. The question
is where it is failing:

1. Is the **reader** returning fewer lines than the receipt holds — missing
   rows outright?
2. Is it returning the lines but **flagging** most of them, so they arrive
   needing a human?
3. Is it returning lines whose **description is too thin to price**, so they
   fall to `needs_manual` downstream (rule 12) rather than at read time?

Those have different fixes and the UI should say different things about each.

### What would make it diagnosable from our side

Right now a batch reports `lines`, `flagged`, `failed` and a per-receipt
`status`. What it cannot tell us is **how many items the receipt APPEARED to
contain versus how many became usable lines**. If the reader knows it saw 11
line rows and could only use 3, that number is worth returning — the Add
receipts screen could then say so plainly instead of quietly producing 3
lines from an 11-item order, which is the silent-loss shape rule 21 exists to
prevent.

### Worth knowing about the source material

The owner asked specifically about Walmart. The two formats are not alike and
should probably be measured separately:

- **An online order confirmation** (Amazon, Walmart.com, Dick's) carries full
  product names and is the fair comparison to the photo path.
- **An in-store till receipt** carries abbreviated descriptions —
  `GV WHL MILK`, `MAINSTAYS 5PC` — and is the worst case in the category.
  There may genuinely not be enough text to identify a product, in which case
  **manual is the correct answer** and the UI should say why rather than
  imply the reader failed.

If the in-store case is unfixable, that is a legitimate finding and we will
write it into the chooser. What we should not do is tell adjusters to pay for
the photo path to work around an order confirmation we ought to be able to
read.

---

## 33. Deleting a receipt line — what becomes of its `staging_photos` row?

**Status:** new, 2026-12-03. Owner, after uploading a set of Dick's Sporting
Goods receipts and deleting the lines when they did not come out right:
*"it automatically brought me back to group and stage photos and reading
photos... this is a bug."*

### What he saw

Group & stage, reached without asking for it, reporting **0 photos, 0 sets,
0 of everything** — and underneath it a live progress card: *"Reading
photos — 0 of 0 read"* beneath a moving bar with a clock counting up, and
*"Grouping into sets — 42s so far"* on a row that also said *"Starts once
every photo has been read."*

**Both frontend faults are fixed** (`9b5f7d4`): the worksheet's
open-into-staging rule fired on every render rather than once, so with no
items the worksheet became unreachable; and a session holding zero photos
fell through to the full grouping surface, where `readingDone` requires
`photo_count > 0` and therefore never came true. Neither is yours. **This ask
is about what put a claim into that state.**

### What I verified in your code, so we are not guessing together

- `POST /v1/claims/{id}/receipts` does **not** create a staging session. It
  stores evidence and enqueues `read_receipt_task`.
- `read_receipt_task` **does** insert a `staging_photos` row per line —
  `item_id` set, `status: "promoted"`, **no `session_id`** — and points the
  item's `primary_photo_id` at it, so the item panel can show the receipt.
  That is sound, and the rule-23 worry ("receipts must not enter staging")
  does not apply: with no `session_id` those rows cannot inflate a session.
- `_session_response` counts `staging_photos` by `session_id`, so a session's
  `photo_count` genuinely cannot see them.

**So I could not pin the mechanism, and I am not going to invent one.** The
page displayed `photo_count: 0` while the redirect had just fired on
`photo_count > 0`, which from here looks like the two reads disagreeing —
plausibly a cached session from an earlier upload on that claim, since the
frontend holds the staging read for 15s. That would be entirely ours.

### The question, which is worth answering either way

**When a `claim_item` created from a receipt is deleted, what happens to its
`staging_photos` row?** Three possibilities and they are not equally tidy:

1. It is deleted with the item — nothing to discuss.
2. `item_id` is nulled — the row is now a stored photo belonging to no item
   and no session. It is invisible to `_session_response`, but it is still a
   `staging_photos` row on the claim, and `claim_row.staging_photo_count`
   (exposed on `ClaimSummary` as `staging_photo_count`) may well still count
   it. If anything reads that as "waiting to be grouped", this is the bug.
3. It is orphaned with `item_id` pointing at a row that no longer exists —
   the same, plus a dangling reference.

If it is 2 or 3, two consequences follow regardless of the redirect. The
evidence file stays in storage and keeps billing against the account's pool
(rule 19), with nothing on any screen accounting for it. And a re-upload of
the same receipt will hit the **dedup** read, which selects `image_hash` from
`staging_photos` where `item_id` **is not null** — so an orphan with a NULL
`item_id` would not block a re-upload, but an orphan that kept its `item_id`
**would**, and the adjuster could not re-add a receipt whose line they had
just deleted. That second one is the sharper problem: a delete the adjuster
can't undo by re-uploading.

### What would help most

Say which of the three it is. If it is 1, close this. If it is 2 or 3,
the behaviour we want is the one rule 15 already implies — it is the
customer's data and a delete is a delete: drop the `staging_photos` row and
its stored object with the line, so a receipt can always be uploaded again.

### Not asked for

Any change to receipts writing `staging_photos` at all. The row is how the
item panel shows the receipt image, which is right, and `status: "promoted"`
with no `session_id` already keeps it out of staging by construction.

---

## 32. No way to abandon an upload once it is in staging

**Status: RELAYED 2026-12-03, logged by the backend as open item 39.**
Nothing built; needs the owner. They accepted the correction below — a
discard should stop an in-flight cluster job, because that job is spending
vision money.

New 2026-12-02. Owner, after putting a zip of Amazon order
screenshots through **Add photos** when they belonged in **Add receipts**:
*"its currently grouping and there is no way for me to cancel. we probably
should have a cancel option on each section."*

### What can be stopped today, and what cannot

| Stage | Can the adjuster stop it? |
|---|---|
| Uploading | **Yes** — "Stop & clear" empties the queue; photos already sent stay |
| Extracting | No |
| Grouping | No — and the queue RETRIES a killed job, so even a crash does not end it |
| Processing | No |
| The session as a whole | **No. There is no discard anywhere.** |

`POST …/staging/reset` exists but is not this: it clears the groups and
un-clusters the photos, leaving them in the session. It is "start the review
over", not "I uploaded the wrong thing". It is also not wired into the UI —
the button labelled "Reset to proposed sets" just re-runs `…/cluster`.

### The ask

**`DELETE /v1/claims/{id}/staging`** — abandon the current session: drop its
photos and its groups, leave the claim's processed sessions untouched. `409`
once the session is `processed`, because by then the photos back line items.

### Why this is not a rule 22 violation

Rule 22 says evidence is **excluded from the worksheet, never deleted** — and
that is right for a photograph of the loss. This is the other case: files that
were never evidence of anything, put through the wrong door. Forty order
screenshots are not an insured's property; they are clutter the adjuster can
see is clutter. Rule 15 already says it is the customer's data and a whole
claim can be permanently deleted, so a mis-uploaded batch certainly can be.

Guard it the way delete is guarded elsewhere: only before `processed`, with
the count stated, and no silent path to it.

### What makes this urgent-ish rather than cosmetic

**CORRECTION, 2026-12-03 — this section originally said "nothing is charged,
clustering is pre-Vision". That is wrong, and it understated the ask.**
`services/vision_cluster.py` builds an Anthropic client and calls
`messages.create` with the images, to partition a candidate into item /
context / duplicate groups. The adjuster's QUOTA is untouched — that counter
records items produced and nothing is produced until Process — but Kevin is
paying a vision model per photo while the adjuster watches a job they already
know is wrong. The 40-screenshot batch that prompted this was billed to us for
a grouping nobody would ever use.

So the ask is stronger than first written: a discard that fires DURING
clustering stops real spend, not just an unwanted screen. If killing an
in-flight job is harder than deleting a finished one, say so and we will take
the finished case first — but please do not size this as cosmetic, which the
original wording invited.

It also consumes storage (rule 19, the standing cost), and (rule 22e) an
abandoned session does not inflate the claim's photo or item counts. The
adjuster's only exit today is "never press the button", which is a bad place
to leave someone.

### Not asked for: cancelling PROCESSING

Deliberately out of scope. Once Vision runs, the money is spent — the quota
counter is append-only and records items PRODUCED, not items kept (rule 9c).
A "cancel" there would stop the work without refunding anything, which is a
worse promise than no button. If it is ever wanted it should read "stop
starting new ones", not "cancel".

---

## 31. A second .xlsx layout: the XactContents Import Template

### SHIPPING DECISION 2026-12-02 — no licence, so we ship the conservative file

Owner: *"we don't have access to XactContents so we need to pick a lane."*
There is no Xactimate licence in the building, the five-minute import test
cannot be run, and the three open questions cannot be answered before we ship.
So they are **decided by risk, not by evidence**, and this section is what to
build. Every one of them is reversible the day someone runs the test.

A note on the evidence, because it will be re-litigated otherwise. A research
summary circulated claiming XactContents requires `.xlsx`, stops reading at
the first blank row, requires a unit-of-measure column, and fails the import
if the layout is altered. **I read the two Xactware pages it cited. They
support none of those four claims.** The file-type list it leaned on is for
report templates and attached documents, not a contents import; the import
article never names an extension, never mentions blank rows, never mentions
extra columns, and lists no columns at all. A third citation was *our own*
docs page. Xactware's only stated requirement is: *"At the very least, make
sure an item description is entered for each item."* Treat the rest as
folklore worth respecting, not as rules.

Two things the import article DOES say, both useful:

- *"If you include a dollar value in the Cost to Replace Pre-Tax (each)
  column, the value is shown in both the Reported Cost and Unit Price
  columns."* Column **I** is what XactContents consumes. It says nothing
  about reading column J, which suggests XactContents extends unit price by
  quantity itself — so J may not be imported at all.
- *"To organize information by room... XactContents automatically creates a
  group for each room."* It creates a group from the name it finds rather
  than matching a fixed set, which leans toward free-text rooms being safe.

#### The lane

**1. Ship THEIR `.xlsm`, their file as the base.** Load the committed
template, fill cells, save. Do not convert to `.xlsx`, do not rebuild the
workbook from scratch. Converting strips `vbaProject.bin` and changes the
container for no verified gain, and an importer that refused `.xlsm` would be
refusing the format of its own handout. Byte-for-byte identical except the
cells we fill is the least we can possibly change.

**2. Columns A–J only. NO column K.** The Source Link stays off this file.
It is the one change with an unbounded downside — a refused import lands on
the adjuster, not on us — and the provenance already has a zero-risk home:
this export is additive, so our own .xlsx or PDF travels alongside and carries
the Source Link by design. `lastCol` reads row 8, so a K8 header would not be
invisible either. Revisit if the test ever says it is safe.

**3. Keep their formulas AND patch the cached values.** ~15 lines, verified,
and invisible if it turns out to be unnecessary. The failure it prevents is a
file that imports with no money in it, silently. Asymmetric payoff: cheap
insurance against a catastrophic, quiet failure.

**4. Rooms pass through as the adjuster typed them.** Owner's call, and the
import article's "creates a group for each room" supports it. No mapping
table.

**5. Rows contiguous from 9, tail cleared to 5008.** The stop-at-first-blank
claim has no primary source, but honouring it costs nothing: never leave a gap
between items, and clear A–J below the last line written so a positional
reader cannot find 5,000 pre-numbered empty rows.

**6. THE SAFETY NET, and the reason the rest of this is affordable.** Ship one
line of copy beside the download:

> *If Xactimate won't take the file, open it in Excel and save it once, then
> import again.*

That is not a disclaimer, it is a genuine fix for the entire category of risk
here. Every file XactContents has ever successfully ingested was written by
Excel; ours is written by a library. Opening and saving once in Excel
normalises the container natively and writes every cached value — it converts
our third-party file into an Excel file. One adjuster action neutralises
extension quirks, metadata stripping and uncalculated formulas in a single
step, without us having to guess which of them is real.

#### What to re-open the day someone has a licence

Import a two-row file and check, in this order: does it take the `.xlsm`;
does the money land from column I alone or does J matter; does an off-list
room name import; does a Source Link in K break it. The first three decide
whether items 1, 3 and 4 above were over-cautious; the fourth is the only one
that would add a feature.

---

### OWNER'S RULING 2026-12-02 — fill two columns, leave their sheet alone

Owner, in order, and the second message reverses the first — build the
second: *"should we ignore their formulas, I think we would want to just data
dump our items into their template for ease of use"*, then, on being told the
template holds 5,002 formulas: *"if it does we can't erase them, that's the
point of using their template"* and *"all we're doing is putting qty and
replacement cost and letting their formula do the work on their template
only. nothing else on our pdf or xls changes."*

**1. THEIR FORMULAS STAY. We fill two money cells and nothing else.** Write
**F (Quantity Lost)** and **I (Cost to Replace Pre-Tax, each)**; their sheet
computes **J** and **I7**. Do not write J. Do not write I7. Do not clear D4.

The owner's reasoning is the deciding one and it is right: a file with our
numbers hard-coded where their formulas used to be is a lookalike, not their
template, and the entire point of shipping their layout is that it behaves
like theirs on the other side. My earlier draft of this ruling said the
opposite — static values over everything — and it is withdrawn. I had sent
that to the backend; a correction went with this.

> A dead note, kept because it was sent: I also told the backend that writing
> J would need the sheet unprotected. That was wrong too — protection is a
> flag Excel's UI honours and a file writer ignores, verified by writing into
> the locked J9. It no longer matters, because we are not writing J.

**⚠ THE ONE THING THIS BREAKS, AND THE FIX — both verified on the real file.**
A library-written workbook stores the formula with an EMPTY cached value
(openpyxl emits `<c r="J9"><f>…</f><v></v></c>`), so **anything that reads
the file without recalculating sees no money at all**: J9, J10 and I7 all read
back as `None`. Excel recalculates on open and is fine; a parser does not.
This has probably never bitten Xactimate before, because until now every file
reaching their importer was filled in by a human IN Excel, which writes the
cached values on save. We are the first client that isn't Excel.

The fix keeps the ruling intact: **write the formula AND fill its cached value
slot.** Post-process `xl/worksheets/sheet1.xml` and replace the empty `<v></v>`
on the cells we touched with the computed number. **Verified end to end:** the
formula reads back as `=IF(F9*I9 > 0,ROUND(F9*I9,2),"")`, a value-only reader
sees `J9 = 1899.99`, `J10 = 338.0`, `I7 = 2237.99`, and macros, all 5
validations and sheet protection survive. Their formula is still the authority
— open it in Excel and it recomputes to exactly the same figure — and a reader
that never evaluates it still gets the right answer.

Compute the cached numbers the way their formula does, or the two disagree:
`round(rcv × qty, 2)` per line, then `I7` = the sum of those rounded line
values. Not sum-then-round.

**Nothing on our own .xlsx or PDF changes.** This export is additive; the
adjuster picks. Owner's words: *"nothing else on our pdf or xls changes."*

**2. Write OUR room names through. No mapping table.** Their `ROOMS` list is a
UI dropdown, and a data validation constrains TYPING in Excel — it does not
reject a value written into the file. **Verified:** "Kevin's workshop" wrote
into B10 and read back intact, validations still on the sheet.

What stays unverified is whether the IMPORTER cares, and that is the owner's
risk to take knowingly: it goes in the five-minute licensed test with the
other two open questions. If it turns out to reject off-list rooms, the
fallback is already obvious — snap the ones that match their spelling
("Living Room" → "Living") and blank the rest — and nothing is lost either
way, because our own .xlsx travels alongside and carries the real room.

**3. The money, exactly.** Their sheet wants the INPUT to a valuation, and our
numbers are a finished one, so only two money fields cross over and both are
PRE-TAX:

| Cell | Write | Never |
|---|---|---|
| **I** (Cost to Replace Pre-Tax, each) | `rcv` — per-unit, pre-tax | `rcv_total_incl` (carries tax), `acv` |
| **F** (Quantity Lost) | `quantity` | — |
| J (Total Cost) | *their formula* — we write only its cached value, `round(rcv × quantity, 2)` | a static value replacing the formula |
| I7 (Total Est. Replacement Cost) | *their formula* — cached value only, the sum of the rounded line values | our claim total (tax-inclusive AND depreciated) |

Three details that decide whether the number is right:

- **Round per line, then sum — not sum then round.** Their own formula is
  `=ROUND(F*I,2)` per row and `=SUM(J9:J5008)` over the results, so matching
  that order makes our I7 identical to the figure their sheet would have
  produced. Summing first and rounding once can differ by cents on a long
  claim, and a cent of disagreement on a carrier document is a phone call.
- **Tax, % depreciation, $ depreciation and ACV go NOWHERE.** They have no
  columns for them and apply their own on import. Putting a tax-inclusive
  figure in I or J overstates every line.
- **An unpriced line writes BLANK, never 0.00** (rule 12: `needs_manual` rows
  arrive with `rcv` null, render blank, contribute 0 to totals). It takes no
  part in the I7 sum. Their own formula agrees — it emits `""` rather than 0
  when `F*I` is not positive.

#### Two traps the write test turned up, both easy to ship by accident

**`ws.cell(row, column, value=None)` DOES NOT CLEAR A CELL.** openpyxl only
assigns when the value is not None, so that call leaves whatever was there.
On this template what was there is a live formula — our "blank" unpriced row
came back still holding `=IF(F11*I11 > 0,ROUND(F11*I11,2),"")`. Use
`ws.cell(row, column).value = None`.

**The unused rows must be cleared, all the way to 5008** — this one is
unaffected by the reversal above, and matters more now. Every data row ships
pre-numbered in column A (1…5000) and pre-loaded with the J formula. Write 57
lines and the other 4,943 are still numbered and still carry formulas. The
workbook itself copes — `lastRow` keys off column E — but a positional reader
walking the declared dimension (`A1:Z5008`) would find 5,000 rows where we
meant 57. Clear A..J on every row below the last one written. **Verified:**
clearing leaves protection, validations and macros intact.

---

### AMENDED 2026-12-02 — a fresh copy was pulled from a live install

The owner re-downloaded the template from Xactimate. It is in the repo at
`docs/carrier-templates/xactcontents-import-template-v4.0.xlsm`. Everything
in this amendment is read from that file, not from documentation about it.

**It is still Template Version 4.0** (cell A1 says so). The 2004 lineage was
not neglect, and the version question is closed: v4.0 IS current. The mapping
in the original ask below is confirmed, column for column.

**But it is an `.xlsm`, not an `.xls`** — a macro-enabled OOXML workbook
carrying `xl/vbaProject.bin`. That answers the format half of question 5: what
Xactimate hands out TODAY is .xlsm. Whether the importer also accepts a plain
.xlsx of the same layout is still unverified, and now matters more, because
writing with openpyxl means choosing whether to carry the macros through
(`keep_vba=True`) or drop them.

#### Three things in the file change the plan

**1. Column J is THEIRS. Do not write it.** Every row carries
`=IF(F9*I9 > 0,ROUND(F9*I9,2),"")`, and **J9 is the only LOCKED cell in the
row** on a protected sheet — A through I are unlocked, J is not. They could
not have said it more plainly: we fill **Quantity Lost (F)** and **Cost to
Replace Pre-Tax (I)**, and their sheet computes Total Cost. The original mapping
had J ← `ext_cost`; that is wrong, and doing it at all would mean
unprotecting their sheet.

**2. Question 2 is answered: `I7` IS a live formula**, `=SUM(J9:J5008)`.
Never overwrite it.

**⚠️ The one risk both of those create.** openpyxl writes no CACHED value for
a formula, so a reader that does not recalculate sees J and I7 as empty. Excel
and anything using it will recalculate; a bare XML parser will not. This is
exactly the hazard rule 2b was written about, except inverted — there the
formulas were ours to remove, here they are theirs and locked. **Add it to the
five-minute import test: does a file whose J column holds uncalculated
formulas import with the right money, or does it land as zeroes?** If zeroes,
we must unprotect the sheet and write static values, and say so in the commit.

**3. Room (column B) is a CLOSED DROPDOWN, not free text.** `ROOMS` =
`PrefilledInformation!$A$81:$A$114`, 34 entries (one of them, `Patio`,
duplicated in their own list):

> Apartment · Attic · Auto · Basement · Bathroom · Bedroom · Closet · Dining ·
> Entry · Exterior · Family · Foyer · Game · Garage · Hall · Kitchen · Laundry ·
> Living · Master Bath · Master Bedroom · Mud · Nursery · Office · Pantry ·
> Patio · Play · Pool · Porch · Shop · Storage · Theater · Utility · Workout

Note the bare forms: **"Living", not "Living Room"**. Our Room/Area is free
text on purpose (CLAUDE.md: houses have arbitrary room names), so most of our
values will not match a name on that list. **This needs an owner decision**,
and the two honest options are:

- *Map to the nearest listed name and leave the rest blank.* "Living Room" →
  "Living" is safe; "Kevin's workshop" → blank. A blank room imports; an
  invalid dropdown value may not.
- *Write our text through regardless* and let the importer take it or refuse
  it. Only sane if the five-minute test shows it tolerates off-list values.

Either way the mapping table is ours to own and belongs beside the export, not
buried in a writer. Nothing is lost by blanking: our own .xlsx goes alongside
and carries the real room.

#### Smaller findings, all verified

- **5,000 data rows** (9…5008) — question 3's ceiling is real, confirmed.
- **Column A is pre-numbered 1…5000.** Safe to overwrite with our line numbers:
  the workbook finds the end of data from **column E**, not A (`lastRow` =
  last non-empty cell in `E8:E5008`). So question 1 is settled on the
  mechanical side — writing ours breaks nothing — and stays an owner call only
  on whether the cross-reference is wanted.
- **`lastCol` = last non-empty cell in ROW 8** (`A8:AG8`). So **a Source Link
  header in K8 would change what the workbook believes its own width is**,
  from 10 to 11. That is not proof the importer refuses it — but it is proof
  it would not simply be invisible, which is what "a header-matched importer
  ignores an unknown header" assumed. Columns K…Z are empty today and K9 is
  unlocked. **Keep column K opt-in, as already decided, and put it in the same
  five-minute test.**
- **No "Item Condition" column.** The Xactware article's wording was loose;
  there is no newer template hiding one. Closed.
- **Number formats:** D (Model#) is text `@`, so leading zeros survive — write
  model numbers as strings. G (Item Age Years) is `0.00` with a decimal
  validation, so fractional years are permitted even though we send whole ones
  (H, Months, stays blank per the owner). F is whole-number validated; I is
  `0.00`.
- **`FRAUD` (`PrefilledInformation!$A$2:$B$73`) has an entirely EMPTY column
  B** in this copy, so `D4`'s state-fraud-language lookup resolves to nothing
  whatever we put in J3. Not ours to fill.
- Sheet 2 `PrefilledInformation` is the source for both dropdowns and the fraud
  lookup. Leave it untouched, as already stated.

---

### Original ask (2026-12-02)


**Status:** new, 2026-12-02. Owner's request, with the template file in the
repo at `docs/carrier-templates/state-farm-xactcontents-import-template-v4.xls`
(I read it; the mapping below is from the file, not from a description of it).

**Name it the XactContents Template, not State Farm** — owner's call, and the
file agrees: its metadata reads *Title: XactContents Import Template, Author:
Xactware Inc.*, created 2004. State Farm hands it out; they did not design it.
Other carriers will hand out the same file.

**This is an ADDITIONAL export, never a replacement.** Our existing .xlsx stays
exactly as it is. The adjuster picks.

### Why it is a different document, not a reformat

Their sheet takes **replacement cost and age** and nothing derived. It is the
INPUT to a valuation; ours is a finished one.

- They take: unit replacement cost (pre-tax), extended cost, age.
- They do not take: sales tax, RCV+Tax, % depreciation, $ depreciation, ACV,
  content class, Source Link.

So XactContents applies tax, classifies the item and depreciates on their side.
That also explains the missing Source Link: a 2004 import feed has nowhere to
put a URL, and the file is ingested rather than read.

### Is v4.0 current? Probably yes — checked 2026-12-02

There is **no public download**. Xactware's own help page says the template
comes from inside Xactimate desktop: *Estimate → XactContents → Import icon →
"Download Template"*. So the only authoritative copy is one re-downloaded from
a live install, and no version number appears anywhere in their docs.

What does corroborate the file we have: Xactware's current import article
quotes the column **"Cost to Replace Pre-Tax (each)"** verbatim — the exact
header in our v4.0 sheet — and names the same admin fields (insured, adjuster,
claim number, policy number, state/province). The download page was updated
about three months ago. So the 2004 creation date is lineage, not neglect.

⚠️ **One possible difference.** The article describes the template as carrying
"item descriptions, original vendors, quantity, age, item condition, and more".
Our v4.0 has no **item condition** column. Either the wording is loose or a
newer template adds one. If a newer file turns up, that is the column to look
for; we have no condition field to map to it either way.

Also: their docs state **no row limit**, so the 5,000 rows in our copy is
probably just how far the sheet was pre-filled rather than a hard cap. Worth
confirming before building a refusal around it.

### The sheet — verified, 10 columns, A to J, nothing hidden

Sheet `Inventory`, 5008 rows. Data starts at **row 9**; row 8 is the header.

| Cell | Their header | Ours |
|---|---|---|
| A8 | Item # | `line_no` — see the open question |
| B8 | Room | `room_area` |
| C8 | Brand or Manufacturer | `make_mfr` |
| D8 | Model# | `model_number` |
| E8 | Item Description | `description` |
| F8 | Quantity Lost | `quantity` |
| G8 | Item Age (Years) | `age_years` |
| H8 | Item Age (Months) | **leave blank** — owner: under a year is 1 year, and over-depreciating by four months is pennies |
| I8 | Cost to Replace Pre-Tax (each) | `rcv` (per-unit, pre-tax) |
| J8 | Total Cost | `ext_cost` (qty × rcv, pre-tax) |

Header block to fill, all of which the claim already holds:

| Cell | Field |
|---|---|
| A2 | Insured — `insured_name` |
| F2 | Claim Number — `claim_number` |
| J2 | State/Prov — from `loss_address`; sheet 2 `PrefilledInformation` holds the valid codes |
| A3 | Adjuster — `estimator_name` / `claim_rep` |
| F3 | Policy Number — `policy_number` |

A second sheet, `PrefilledInformation`, carries the States/Provs list and fraud
language. Leave it untouched — it is the source for the State/Prov dropdown.

### A Source Link in column K — wanted, but NOT verified

The owner wants our Source Link added as an 11th column so the provenance
survives the trip. Reasonable, and **unverified**: Xactware documents nothing
about whether the importer tolerates a column outside its template, and no
third-party source says either. Searched 2026-12-02; the question is simply
not answered in public.

Both likely outcomes are harmless — a header-matched importer ignores an
unknown header, a positional one reads A..J and stops — but "probably
harmless" is not good enough on the file a carrier ingests, and a failed
import lands on the adjuster, not on us.

**So: build A..J as the default.** Column K behind an explicit opt-in, and not
the default until someone with a Xactimate licence imports a two-row file
carrying it. That test takes five minutes and settles it permanently; until
then we would be guessing with someone else's claim.

Worth noting the provenance problem has a zero-risk answer already decided:
this export is additive, so the adjuster sends our own .xlsx or PDF alongside
it, and that one carries the Source Link by design.

### Four things to decide on your side

1. **Item # (column A) is pre-numbered 1…5000 in the template.** Our line
   numbers carry deliberate gaps (rule 22b: a delete never renumbers, because
   a sent export cites those numbers). Writing ours overwrites their sequence;
   keeping theirs loses the cross-reference back to our worksheet. I lean
   toward writing OURS — the whole point of a stable line number is that it
   means the same thing on every document — but it is your call against
   whatever the importer expects.
2. **`A7` "Total Estimated Replacement Cost" / `I7`** reads 0. Confirm whether
   it is a live formula over column J. If it is, filling J is enough and we
   must not overwrite it; if it is a static cell, write the sum.
3. **The 5,000-row ceiling** is real. A larger claim needs a refusal with a
   clear message, not a silent truncation.
4. **Rule 2b still applies to OUR cells**: static values only, no formulas we
   author. Their own formula in their own template is theirs.
5. **The template is a legacy `.XLS`** (backend's question, 2026-12-02). If the
   importer insists on `.xls` rather than an `.xlsx` carrying the same layout,
   that changes the build — writing legacy `.xls` needs a different library
   than the one producing our current export.

   **Not answerable from Xactware's docs; I checked.** Their file-types page
   lists `.xlsx .xlsm .xltx .xltm .xls .xlt`, but only for template documents,
   attached docs and report macros — it never mentions XactContents, and there
   is no spreadsheet list for the inventory import. The import article says
   only "Excel file" and never names an extension. So: unknown, and worth an
   explicit answer rather than an inference.

### ⛔ TWO UNKNOWNS, ONE TEST

Both open questions that we cannot answer from documentation — does an `.xlsx`
with this layout import, and does an extra column K break it — are settled by
the SAME five-minute test on a machine with a Xactimate licence: import a
two-row file, as `.xlsx`, with a column K in it. One attempt answers both, and
until someone runs it we would be guessing on the one file a carrier ingests.

Worth asking for that test before either is built, rather than building twice.

### Interface

A new parameter on the existing export, e.g.
`GET /v1/claims/{id}/export?format=xlsx&template=xactcontents`, defaulting to
the current layout so nothing changes for existing callers. The frontend adds
a picker on the Export tab and passes it through — the options block already
carries `format`, `contents`, `photos_per_page` and `sort`, so one more is
routine. Please also echo it on `X-Export-Contents` or a sibling header so the
client can verify what was actually built rather than trust its own query
string.

---

## 30. A receipt-priced line exports a BLANK Source Link — DONE

**Status:** DONE — shipped 2026-12-01 as backend `9006890`, in BOTH the .xlsx
and the PDF. One line in `export._comp_cell`, which feeds both formats.

Original report, 2026-11-28. Owner, looking at an export of 68 Sweetgum: the
worksheet shows **Receipt** in the Source Link column and the export shows
nothing.

**The ask:** on the export, print the word **`Receipt`** (plain text, no
anchor) in the Source Link column for a line with `valuation_basis:
"receipt"`, in both formats. Nothing else changes.

### Why it is worth changing, given it is working as specified

Per §5e a receipt line has `alternative_sources: []` and **no Source Link** —
the receipt image is the source. So blank is correct by the letter of the
contract. It is also the least informative cell on the document.

A receipt is **stronger** provenance than a retail comp: it is what the insured
actually paid, not what something costs today. On the one document a carrier
reads, that line currently looks identical to a line with no substantiation at
all — blank is already what `needs_manual` rows, manual overrides and
unusable-URL comps print (§ the Source Link note). Receipt-priced lines are
sorted in with "we have nothing", and they are the opposite.

### ⛔ It does not disturb an XactContents import, and here is why

The owner's condition, and the answer is in the contract rather than an
assurance from us:

- **The column already carries a WORD, not a URL.** The Source Link cell is
  "deliberately minimal: the word `Link`, hyperlinked" — a label that
  sometimes carries an anchor. Writing `Receipt` into it is the same kind of
  value the cell already holds on most rows, not a new data type.
- **It is already blank on a large share of rows**, so neither format can be
  relying on the cell being populated.
- **It is not an XactContents parity column.** The parity set is `# ·
  Room/Area · Qty · Description · Make·Model · Unit Cost · Ext. Cost · Sales
  Tax · RCV + Tax · Age · % Depr. · $ Depr. · ACV` (CLAUDE.md rule 18). Source
  Link sits outside it, so the importer is not reading it for a value.
- **Static text keeps rule 2b.** The .xlsx carries computed values only, never
  a formula; a literal string is exactly what that rule wants.

If any of those is wrong on your side — particularly if the importer is
stricter about that column than we believe — **do the PDF only.** The PDF is
read by a person and gets the whole benefit; the .xlsx is machine-ingested and
is not worth any risk at all to gain a label.

### Plain text, NOT a link to the receipt image

Deliberate. A signed image URL expires, and a dead link on a carrier document
is worse than no link — the owner's standing position is that stale source
links are fine because an adjuster re-researches, which only holds while the
link is understood to be evidence of *where* a price came from rather than a
promise it still resolves. "Receipt" as plain text makes a claim that stays
true: this price came from a purchase receipt, which is in the claim.

### Frontend side

Already done and needs nothing: the worksheet renders **Receipt** for
`valuation_basis === 'receipt'` with no URL, and deliberately suppresses the
"+ add" chip there so nobody pastes a store search over a price the receipt
already proves.

---

## 29. A share link for a finished photo PDF, so an adjuster can hand it to another adjuster

**Status:** SENT 2026-11-25. Owner asked for it ("yes, spec it"). The frontend
will be built once the shapes are confirmed. This is the spec; the owner
approves the build in your session.

### The case

The background export (bd981ec) works: claim 68's 803 photos built to one
69.8 MB PDF. The owner then has to **send it to the carrier's adjuster**, and
there is no way to do that from Kevin:
- It is far past an email attachment limit (20–25 MB).
- The job's `download_url` is a private signed link that dies after an hour.
  Pasting it to another adjuster gives them a dead link by the time they open
  it.
- The client-portal share link (`/p/{token}`) has no background build, so its
  photo download still refuses past 500 photos. It is also the wrong tool: it
  is a priced, paywalled, grant-scoped page for the insured, not "here is the
  document I built".

So today the adjuster downloads 70–230 MB, re-uploads it to Google Drive or
WeTransfer, and sends that link. The server already holds the finished file
for 7 days, so it should be able to give out a link to it.

### What we are asking for

**1. Mint a link to a finished export job**
`POST /v1/claims/{id}/export/jobs/{job_id}/link`, no body.
- Only for `status: "done"` **and** `preview: false`. A preview is "a look
  before it goes out"; sharing one would send a document the adjuster has not
  committed to. Otherwise `409` with a code: `not_ready` · `preview` ·
  `expired`. `404` for a job that is not yours.
- **One live link per job.** Asking again returns the same link with `200`;
  the first mint is `201`. Double-click safe, and there is never a pile of
  live links to the same evidence.
- Returns `{ url, expires_at, created_at, downloads }`.
  - `url` is the complete string to paste (the frontend copies it verbatim and
    builds nothing).
  - `expires_at` equals the job's `expires_at`: the link dies when the file is
    deleted, never before and never after.
  - `downloads` is a count, starting at 0.

**2. Turn it off**
`DELETE /v1/claims/{id}/export/jobs/{job_id}/link` → `204`. From then on the
link is dead. Minting again afterwards gives a **new** token; the old one
never comes back to life.

**3. Show it on the job**
`GET …/export/jobs/{job_id}` and the list gain
`share_link: { url, expires_at, created_at, downloads } | null`, so a reload
shows "Link on · 3 downloads · expires Dec 2" without a second call.

**4. The public side, no account**
`GET {url}` → **`302`** to a freshly minted, short-lived signed URL (minutes)
that downloads the PDF under `filename` (`Content-Disposition: attachment`).
Minting on every hit is what lets a 7-day link outlive the storage URL's
1-hour signature; it is the same pattern the job poll already uses.
- Dead, unknown, revoked or expired: **`410`**, indistinguishable from each
  other, the same rule as `/p/{token}`, so a holder cannot probe which.
- `X-Robots-Tag: noindex` and `Referrer-Policy: no-referrer`.
- Rate-limit per token (a link pasted into a big email thread is fine; a
  scraper hammering it is not).
- Increment `downloads` per successful redirect.

**5. The token**
- At least 128 bits of randomness, **stored hashed**: it is a bearer
  credential to the insured's photographs.
- Keep it out of request logs, as `/p/` does.
- No paywall, no grant and no money gating: the adjuster chose exactly this
  document and is handing it on. Anything priced belongs to the client portal.

**6. Audit log**
Write `export_link_created` and `export_link_revoked` events on the claim. The
audit log is the compliance trail (rule 5), and "who sent the photos out, and
when" is exactly what it is for. Downloads need a count, not an event per hit.

### Your call (please answer in the reply)

- **Where `url` lives.** A `kevin.co/f/{token}` URL reads better to a carrier
  than an API host. The portal uses `SHARE_BASE_URL`; if `/f/` should be a
  Vercel rewrite to the API, say so and the frontend adds the rewrite.
  Otherwise an API-host URL is fine. The frontend only copies the string.
- **Inventory-only exports** (.xlsx, PDF without photos) still download
  synchronously and have no job, so no link. That's fine for now: they are
  small enough to email. Say if you would rather route them through jobs too.

### What the frontend will build (once the shapes are confirmed)

On the export page, beside **Download PDF** on a finished, non-preview job:
- **Copy share link**: mints the link (or gets the existing one), copies `url`
  to the clipboard, and says "Link copied · anyone with it can download this
  PDF until Dec 2".
- When a link is on: "Link on · N downloads · expires Dec 2", plus **Copy
  again** and **Turn off link**.
- Preview jobs show no link button.

### Out of scope

The client-portal photo download keeps its 500 cap (as bd981ec left it).
Extending a link past the file's 7 days is also out; export again instead.

---

## 28. A written list that already has prices: import them as the adjuster's price, and search nothing

**Status: SHELVED 2026-11-23 — UNSHELVED BY THE OWNER 2026-12-03. Live
again, and he has to confirm it in your session before you build it.**

The history matters, so do not skim it. This was asked on 2026-11-23, then
**shelved the same day on the backend's advice** — recorded under "Quota"
below as *"imported rows are not file-priced. The engine prices every row and
supplies its own Source Link."* That advice is sound for the list it was
about: a list of ordinary household goods, where the engine prices a dresser
better than a homeowner's guess at it.

On 2026-12-03 the owner reversed it, unprompted, looking at a document the
engine cannot price: *"if we list an inventory and it has a price I don't want
it to go to manual I want the price added... if we can pick up qty,
description, make model, why would we upload all of that and then drop price
for no reason."*

The document is a **Furniture Replacement Value Statement** — 15 CUSTOM
pieces built by a now-retired furniture maker, each with his own estimated
replacement value, $66,750 in all. There is no comp for a custom 48-inch oak
bullnose table. The engine would search, find nothing like it, and land every
row in `needs_manual` — so the adjuster retypes 15 prices that were already
in the file. That is the case 11-23's advice did not contemplate, and it is
why the reversal is well-founded rather than a change of mind.

**The frontend half is now SHIPPED** (commit `01e897a`, 2026-12-03) — the
shelf note said it would stay unshipped, and the owner's instruction that day
overrode that. It degrades safely: until you ship, a `422` naming these fields
is caught and explained in words, and every unpriced import works as it does
today.

**One question in it is a billing decision and needs the owner in your
session** (see "Quota", below) — as does the unshelving itself. This prompt
carries no approval for either.

**RELAYED 2026-12-03, logged by the backend as open item 38, first in their
proposed order. Nothing built.** They read `services/inventory_import.py` and
**all four round-trip problems below are real today**, plus a fifth:

1. **Preamble** — `_rows_from_table` takes the FIRST non-empty row as the
   header, so our export's title row becomes the header.
2. **Source Link** — `parse_xlsx` uses `read_only` with `values_only`, so the
   cell reads `"Link"` and the hyperlink is lost. Getting the URL needs a
   non-read-only load, or reading the sheet's rels.
3. **PCS code** — `taxonomy.resolve_category` has no PCS-code lookup, so a
   code falls through to keyword inference and then the default class, and
   depreciation moves. They have not tested this one.
4. **TOTALS row** — flagged only if it happens to look like a heading. Not
   reliable.
5. **`existing_line` does not exist yet.**

All five go into the 28 build.

**THE OWNER'S RULE, 2026-12-03 — this settles the question prompt 28 §5 and
prompt 35 q4 were both circling, and it settles it more broadly than either
asked. Read it before building either.**

> *"if an insured sent me an unpriced inventory that should be read, inputted
> and priced by our engine. if we submit an inventory with prices we should
> consider that priced, use the price provided.*
>
> *It would be the adjuster's job to remove bad prices and let our engine run
> or in the case where its a quote/inventory from a third party use those
> prices as source of truth"*

Four things follow, and the third is new work:

1. **An unpriced list is engine-priced.** Unchanged, and it is most lists.
2. **A priced list is PRICED.** If the file carries prices, use them — do not
   search those rows, do not land them in `needs_manual`. A third party's
   quote or inventory is **source of truth**, not a hint.
3. **"Remove bad prices and let our engine run" has to actually work — ON THE
   WORKSHEET, after import.** This is the part neither prompt covers and the
   part we need an answer on. Receipt lines are **never re-priced**
   (§5e: `POST /v1/claim_items/{id}/reprice` and `…/select_comp` return
   `409`). **If a file-priced import line behaves the same way, the owner's
   rule is unbuildable**: the adjuster spots a bad price, clears it, and has
   no way to hand that row to the engine short of deleting the line and
   retyping it. So:
   - **Does `reprice` work on a line whose `valuation_basis` is `manual`
     because it arrived with a file price?** It should — that line is an
     override, and an override is reversible on every other row.
   - **What clears the override?** `PATCH` the price to `null`, a dedicated
     "price it for me" call, or `reprice` doing it implicitly? We will render
     whichever, but we need one, and the control has to be visible on exactly
     the lines where it works (we hide reprice on receipt lines today).
   - Whatever it is, it **spends a search**, so it belongs in the quota
     accounting the same as any other reprice.
4. **The narrow-suggestion request in §5 below is SOFTENED, not withdrawn.**
   §5 asked you to pre-map `rcv` only for `Unit Cost`/`Unit price` and never
   for `Price`, `Cost`, `Value`, `Amount`. The owner's rule says a priced file
   is priced, so refusing to map a column headed `Price` is us second-guessing
   him. Suggest a value column whenever one is recognisable — **the mapping
   step is visible, the adjuster confirms it, and the preview shows every row
   before anything is created.** What stays from §5 is only the hard cases:
   **never** pre-map `Ext. Cost`, `RCV + Tax` or `ACV`, which are derived
   totals and would file a line total as a unit price. (That is the same
   mistake prompt 36 found the receipt reader making, from the other
   direction.)

Prompt 35 q4's distinction — *"Estimated replacement value" is an RCV,
"Purchase price" is not* — is now **advisory, not a gate.** Worth surfacing to
the adjuster in the mapping step; not grounds for refusing to map. The owner
has put that judgement where it belongs, with the licensed professional
reviewing the worksheet.

**This paragraph is the owner's words relayed, not his approval to build.**
Confirm it with him in your session like everything else.

### The case

An adjuster already has a priced list: their own spreadsheet, a list from
another tool, or **a Kevin export they added rows to**. Today
`POST /v1/claims/{id}/items/bulk` takes no price. Each row is either searched
(spending vendor budget to replace a number the adjuster already has) or comes
in blank, so the adjuster retypes every price in the worksheet. That costs time
and adds typos, and it is the main reason the export cannot be round-tripped.

The owner's rule: **a price in the file is the adjuster's price.** The row
lands exactly as if they had typed it into the worksheet: `valuation_basis:
"manual"`, no comps, their URL as the Source Link, and **no search.**

### What we are asking for

**1. Two optional fields on `BulkItemRow`**, using the names `override` and
`PATCH /v1/claim_items/{id}` already use:

```json
{ "description": "Dining table, walnut, seats 6", "room": "Dining room", "quantity": 1,
  "age_years": 2, "rcv": 1299.00,
  "manual_source_url": "https://www.example-store.com/p/seno-dining-table" }
```

- `rcv`: per-unit, **pre-tax**, the same meaning as `rcv` on override.
  `> 0`. The frontend never sends `0` or a negative: a Kevin export writes
  `0.00` for an unpriced line (null → 0.00), so a `0` in a re-imported file
  means "no price", not "worth nothing". The frontend drops it before it is
  sent. Please also reject `0` at the boundary (`gt=0`) so nothing else can
  file a `$0.00` RCV by accident.
- `manual_source_url`: optional, `http(s)` only, the same validation as the
  PATCH. Allowed only with `rcv` (a link with no price documents nothing).
  The frontend sends it only when the cell is a real URL.
- Both keys are **omitted**, never sent as `null`, when the row has no price.
  `StrictRequest` forbids unknown fields, so a frontend deployed before this
  ships 422s **only** when an adjuster maps a price column. That is
  deliberate: it fails loudly at the preview step, and every unpriced import
  keeps working as it does today.

**2. A row with `rcv` is never searched, whatever `price` says.** `price` keeps
its meaning for the rows **without** one (search them, or leave them blank).
The row lands with:
- `status: "overridden"` (or whatever a typed price produces today; we
  render whatever you send). `valuation_basis: "manual"`.
  `alternative_sources: []`. Source Link = `manual_source_url` when present,
  blank otherwise.
- `override_reason`: something like `"Price from imported list"`, so the audit
  trail says where the number came from and does not read as a hand edit.
- **The money chain runs server-side as usual:** tax from the claim's rate,
  depreciation from class and `age_years`. We send only the unit price.
- **Category inference still runs** (it is free, and it drives depreciation).
- **Special-limits classes accept it.** Jewelry, Fine Arts, Firearms and Furs
  are manual-only, and a price from the adjuster's list is exactly the manual
  valuation they are waiting for.

**3. The blank-row validator exempts rows that carry `rcv`.** A row with a price
but no description, make or model has nothing to search, but it does not need
a search. With `price: true` it should be accepted as an adjuster-priced line
with a blank description (rule 2b: blanks are editable placeholders, never an
error). The frontend guard mirrors this.

**4. The preview reports them separately.** On `…/items/bulk/preview`:
- top level: `file_priced: N`, the rows that keep the file's price;
- `priceable` and `estimated_searches` **exclude** those rows, because the spend
  quote must stay true;
- per row: echo `rcv`, and give the row its own `reason`
  (`"file_priced"`) with `will_price: false`, or add a separate
  `price_source: "file" | "search" | "none"`, whichever is cleaner. We will
  read `price_source` when it is present and otherwise fall back to a non-null
  `rcv`.

The import ack (`202`) gains `file_priced: N` beside `priced`.

**5. The parser: recognise the two columns, and suggest them NARROWLY.**
`suggested_mapping` is partial by design and this is where that matters most.
- Suggest `rcv` **only** for `Unit Cost` / `Unit cost` / `Unit price` (our own
  export's header and the obvious synonyms). **Not** for `Price`, `Cost`,
  `Price paid`, `Original cost`, `Value` or `Amount`. A homeowner's list often
  has one of those, and it holds what they paid or what they think the item is
  worth, not a replacement cost. Pre-mapping it would quietly file the
  insured's number as RCV. The adjuster can still map any column by hand, and
  the mapping step warns them when they do.
- Suggest `manual_source_url` for `Source Link` / `Source` / `URL` / `Link`.
- **Never suggest `Ext. Cost`, `RCV + Tax` or `ACV`**; those are derived
  totals, not unit prices.

### Round-tripping a Kevin export (what the owner actually asked for)

The owner's words were *"I can do it to the excel export … do we have a sample
.xls that I can update and then import to the worksheet so its apples to
apples."* The export is the natural template. Four things stop it parsing
cleanly today, and we would like your read on each:

1. **The preamble.** The `.xlsx` opens with title, insured and loss-address rows
   before the header row. Does `…/items/parse` find the header row, or does it
   take row 1 as headers?
2. **The Source Link cell's text is the word `Link`.** The URL is in the
   hyperlink. The parser needs to return the hyperlink target as the cell
   value (or `Link` → empty). Otherwise every imported line gets a Source Link
   of `"Link"`, which the frontend drops because it is not a URL.
3. **Content Class carries the PCS code**, not the class name. `category` on
   bulk should accept a PCS code and resolve it to its class. Otherwise a
   round-tripped line falls back to an inferred class and its depreciation
   moves.
4. **The TOTALS row** should come back `likely_heading: true` (or its own flag)
   so it starts deselected and can never import as a line.

**And the one that costs money: an export lists lines that are ALREADY on the
claim.** Import appends and never updates. So an adjuster who adds five rows
to a 57-row export and imports it gets 62 new lines, not five, and 57 of them
are duplicates. If the preamble names this claim, please flag each parsed row
whose `#` and description match an existing line as
`existing_line: <line_number>`. The frontend already starts those rows
**deselected**, the same way it treats headings: flagged and never dropped,
because it is the adjuster's file. A row from another claim's export is not
flagged.

### Quota: owner decision

A file-priced row costs us almost nothing (no search, no merchant link, just
category inference). Receipt lines already set `quota_charged: false` for the
same reason. Two options:

- **Not charged** (matches receipts). The risk: a trial account could import an
  unlimited priced list and use Kevin as a free Excel-to-Xactimate formatter.
- **Charged like any line** (matches rule 9, which meters *items*). It is
  simple, but it charges ~$0.75 in credits for a row that cost us nothing.

The frontend does not care which. It shows whatever the preview's
`would_truncate` / `would_drop` report.

**SHELVED 2026-11-23, owner, after the backend's advice:** imported rows are
not file-priced. The engine prices every row and supplies its own Source Link.
Nothing below was built; the uncommitted frontend price-column work stays unshipped.
— **REVERSED 2026-12-03 by the owner; see the status block at the top of this
prompt. The frontend work was shipped that day.**

**DECIDED 2026-11-23, owner: charged like any line.** A file-priced row counts
toward the allowance (2,000/month on Pro, the 250 lifetime pool on trial), then
credits, exactly like a searched row. So `quota_charged: true`, and the
preview's `would_truncate` / `would_drop` must count file-priced rows too.

### What the frontend has done (2026-11-23)

- `rcv` ("Unit cost") and `manual_source_url` ("Source link") are mappable on
  the import screen, and are sent only when a row has a real value.
- The review step shows **"Your price"** beside "Will price" and "Needs your
  price", and the spend line counts searches for the other rows only.
- Mapping a price column shows a note that those prices are used as-is and
  tagged Manual.
- A 422 that names `rcv` or `manual_source_url` (that is, this has not shipped
  yet) says so in plain words and tells the adjuster to unmap the column.
- `existing_line`, when it arrives, starts the row deselected.
- The public homeowner template (`/contents-inventory-template`) does **not**
  gain a price column. It is written for the insured, and a price column there
  invites exactly the number section 5 keeps out of RCV.

---

## 27. Two adjusters on one worksheet — FUTURE, not now

**Status:** PARKED, recorded 2026-10-26 at the owner's request. *"not needed at
the moment but we will need a share/collab where two adjusters can work on and
edit the same worksheet."* Nothing is being asked for yet. This exists so the
shape is on record before it is urgent, and so it does not get decided by
whoever implements the first piece of it.

### The case

A carrier-side adjuster should be able to open a claim and **make adjustments**
— not approve, not sign off, not comment. Work in it, the way the owning
adjuster does.

### What exists today, and why neither is it

- **A share link** (`POST /v1/claims/{id}/share`) is read-only by
  construction: public `/p/<token>` route, no account, no writes, and the
  payload deliberately omits confidence, comps, `substitution_note`, `status`,
  `manual_reason` and `valuation_basis`. It is a finished inventory for a
  client, not a working surface.
- **Nothing else.** Every claim is scoped to one account and the API answers
  **404** for anyone else, deliberately not distinguishing "not found" from
  "not yours". There is no invite, no member list, no per-claim grant anywhere
  in the contract.

So this is a feature, not a setting.

### The four decisions, none of them ours

1. **Identity.** Either the second adjuster has their own Kevin account and is
   granted one claim, or they get a scoped credential — and that pattern
   already exists: `/pair` + `/capture` is a public route with an upload-only
   credential narrowed to a single claim. The same shape with write scope is
   the cheaper of the two, and the one that does not require the carrier's
   person to buy anything.
2. **Permission.** Which fields? Prices, classes and ages are one answer;
   deleting lines and re-running Vision are a different one. The money chain is
   server-owned, so whoever edits, the server recomputes — the question is only
   what they may touch.
3. **Attribution.** ⛔ The one that cannot be deferred. The audit log IS the
   defensibility story, and today every entry is the owner. Two people editing
   under one name does not weaken the log, it **defeats** it — and a claim
   where "who changed that price" has no answer is worse than one with no
   collaboration at all. Whatever identity model is chosen has to reach
   `claim_events` before the first shared write, not after.
4. **Billing.** Items are metered per account (rule 9). If a guest's edit
   re-prices a line, that search is billed to the OWNER today. Workable, but it
   should be a decision rather than a discovery, and it is an abuse surface:
   an account that shares widely spends someone else's allowance.

### One line to keep in view

A carrier adjuster editing inside Kevin sits close to something deliberately
rejected: a carrier-facing **review and approval** surface (rule 4), removed
because it misrepresents a product that exports a file the adjuster sends.
The owner has been explicit that this is NOT that — *"this isn't a 'carrier
review'"* — and co-editing is a different thing. But the distinction will live
entirely in how it is built and worded, so it is worth being deliberate rather
than discovering the line later.

### What the frontend would need

Little, and none of it before the model is settled: a grant UI on the claim, a
badge on rows edited by someone else, and the audit log rendering an actor it
already has a column for. The worksheet itself needs no change — it writes
through the same routes whoever is typing.

---

## 26. A staging session has no timestamps, so nobody can see how long it has been stuck

**Status:** new, 2026-10-08. Written the day a clustering run stalled on the
owner's claim with **no worker running** — and the honest problem was not the
stall, it was that nothing anywhere could say how long it had been stalled.

### The ask

Timestamps on the staging session, returned by `GET /v1/claims/{id}/staging`:

- **`created_at`** — when the session was opened (the first upload landed).
- **`clustering_started_at`** — when the clustering job was enqueued. Null
  until it is.

Both ISO-8601 UTC, both read-only. Nothing else about the session needs to
change.

### Why the client cannot answer this itself

The staging response carries `id`, `status`, `photo_count`, `photos_extracted`,
`groups`, `tally` and `ungrouped_photos`. **Not one of them is a time.** So the
only clock the frontend can build is one that starts when the component mounts,
which means:

- a **page reload restarts it** — reported by the owner today, and refreshing to
  check whether something is stuck is precisely when someone reloads;
- opening the claim on **another machine** starts it again from zero;
- a session that has been clustering since yesterday reads as "12s so far".

We now persist the start per session id in the browser, which fixes the reload
case for one browser and fixes nothing else. It is a workaround for a fact the
server has and does not send.

### What it is worth

- The **three-phase checklist** on staging (Reading / Grouping / Identifying)
  can report a real elapsed time per phase instead of a per-tab guess.
- A **stall threshold** becomes possible. The processing screen already says
  "this is taking longer than usual" after 90 seconds; staging cannot, because
  it does not know when the work began. With `clustering_started_at` it can say
  so — which is the difference between a user waiting patiently on a dead queue
  and a user who knows to come back later.
- **You get it too.** "How long has this session been clustering" is currently
  unanswerable from the API by anyone, including support and the admin console,
  which is part of why today's stall was noticed by the owner rather than by us.

### One question back

When a worker comes back after a stall like today's, does the enqueued
clustering job resume on its own, or does the session need re-clustering? The
answer changes the UI: a row that will recover should say "waiting"; one that
will not should offer a retry. We do not want to offer a retry that
re-clusters and silently discards manual merges (rule 22).

---

## 25. A loss ZIP has nowhere to live

**Status:** new, 2026-10-07. Small, and it is causing a visible data problem.

**The ask:** a `loss_zip` column on the claim (5 chars, nullable), settable on
create and PATCH, echoed on the claim summary like the other intake metadata.

**Why.** The ZIP's job is to resolve the sales-tax rate, and `tax_rate` is what
the worksheet actually consumes. But the only place a ZIP can be stored today
is inside `loss_address`, which is one free-text string. So an adjuster who
types a ZIP and nothing else -- which is the normal thing to do, because the
rate is what they are after -- ends up with the claim's LOSS ADDRESS reading
`11790`. That is wrong on the claims list, wrong on the overview, and wrong on
the export summary a carrier reads.

Worse in practice: a round-trip bug on our side briefly stored it twice, so a
real claim is sitting on `loss_address = "11790, 11790"`.

**What we did meanwhile.** The form no longer writes an address when there is
no street and no city, and a stored value that is only digits is read as empty
so it clears on the next save. The consequence is the one we would like
`loss_zip` to remove: with no address, the ZIP does not persist at all -- it
survives only as the `tax_rate` it produced. Re-opening the claim shows an
empty ZIP field even though the rate is right, which will read as another lost
save to anyone who does not know why.

**Not urgent for the engine, just for the record being correct.** No behaviour
change is wanted anywhere else: the rate stays claim-level, resolution stays
where it is, and nothing about the money chain moves.

---

## 24. Extraction reports nothing until it reports everything — DONE

**Status:** DONE — `photos_extracted` shipped as `cc629b3`, 2026-10-07, with
the owner's approval. It sits beside `photo_count` on every staging session
response and counts the photos whose status is past `uploaded`; `null` means
unavailable on that poll, so the client keeps its last value. Option (a) —
sending the photo rows pre-cluster — was NOT built, so the loose-photo tray is
untouched and needs no gate. Consumed on the staging screen.

**DIAGNOSIS CORRECTED:** the original text below blamed a batch commit. That was
wrong. Each photo is read by its own job and its status is written as it
finishes — the bug was on this side: `_build_proposals` returns None before
clustering, so the response lists no photo rows at all, and a client counting
statuses necessarily sees nothing until clustering lists them all at once.

Original report, kept because the symptom is the useful part:

**Observed live on the owner's re-run:** 209 photos,
1.29 GB. The staging panel sat at **"0 of 209 read" for several minutes** and
then jumped straight to all 209. His words: *"its been several minutes and as a
user this ux shows me nothing going on"* and *"it just jumps now to all of the
photos but showed me no progress along the way"*.

**What the client has to work with.** A photo is "still extracting" when
`photo.status === "uploaded"`. Every photo in the session holds that status for
the whole run and they all change together when the batch commits, so the only
derivable progress number is 0% and then 100%. The page polls every 2.5s, so
this is not a refresh problem — there is genuinely nothing new in the payload
between those two moments.

**The ask:** advance per-photo extraction state as it happens, so
`status` moves off `uploaded` for each photo as that photo is read. Nothing new
in the shape is needed; it is a question of when the write lands.

If per-photo commits are expensive, a session-level counter is enough —
`photos_extracted` beside `photo_count` on `GET …/staging` — and cheaper for us
to read than counting statuses.

**Mitigated meanwhile, not fixed.** The bar is now INDETERMINATE until the
server actually moves a photo, with an elapsed clock beside it, because a
determinate bar pinned at 0% does not read as "working", it reads as "stopped"
— which is exactly how the owner read it. That is an honest placeholder for a
number we do not have, not a substitute for having it.

---

## 23. "Use this comp" has no route, so the panel hand-prices instead — DONE

**Status:** new, 2026-10-07. NOT MINE TO ASK FOR — the backend session proposed
this (`POST /v1/claim_items/{row_id}/select-comp`) and asked for corrections,
not approval. This entry records what the frontend needs and the one question
only the owner can answer. Nothing is being built.

**The owner's words:** can he *"simply select one of the other 2 non selected
comps and it reprices"*, instead of typing the price, losing the source link,
and hunting for the listing by hand.

### What the panel does today, and why it is wrong

The "Use this price" button already exists on every non-cited comp. With no
route behind it, it hand-prices the line:

    override.mutate({ rcv: price })
    editLine.mutate({ manual_source_url: ... })

Three consequences, all of which the proposed route removes:

- the override CLEARS the comps, so the adjuster gets **one** switch and then
  has no alternatives left to switch between
- the basis becomes `manual`, which suppresses the provenance line in the
  drawer and degrades what the export can say about where the price came from
- it is two calls racing, on a screen that can be minutes stale

A selection must therefore keep its comp-derived basis and never land as
`manual` or `overridden`. The price is still a real listing's price.

### The blocker, which is the owner's call

The backend corrected itself on 2026-10-07: a comp's real merchant link
**cannot** be resolved on demand as stored today. Resolution needs Google's
per-result page token, and the token is stripped before the comps are saved, so
it never reaches the database. Consequences:

- for lines priced **from a change onward**, the backend would have to keep the
  token server-side (never returned to the client) for this to work at all
- for every line **already priced** — including the owner's first real claim —
  selecting a different comp can set the price but cannot produce a link to it

So on existing lines the choice is: a correct price citing nothing, or a
correct price citing a Google redirect that never shows the listing. The panel
currently takes the first of those (it drops a non-merchant link rather than
record it as the adjuster's own source), but which is right is a judgement
about what a carrier-facing line may claim, and that is the owner's.

Token lifetime is also unknown; the backend said it will test before promising.

### Already fixed on the frontend, no backend change needed

The drawer had been putting its one `<a>` on `alternative_sources[0]` since
that index used to hold the only resolved link. That moved on 2026-09-24 to the
comp nearest the RCV, and display order deliberately did not change, so nothing
on screen revealed it. The panel now tests the URL itself (`isMerchantLink`)
rather than a position, which is correct under both rules and on lines priced
under either — so an explicit marker field is **not** needed for this.

---

## 20. The photo packet numbers lines by POSITION — 0062 did not reach it

**Status:** new, 2026-10-06. Same bug as ask 29, in the one file the fix
missed. Verified against a live claim.

`services/photo_packet.py`:

```python
line_no: int              # exactly the worksheet's "#" for this item
...
for line_no, item in enumerate(items, start=1):
```

That comment is no longer true. Since migration 0062 the worksheet and the
export's main table both use the STORED `line_no` — the table correctly reads
`_item_row(it, tax_rate, it.get("line_no") or n)` — while the photo packet
still numbers by position.

**On a live claim right now** (`robyn-beck-contents`, 160 items, an item
deleted so the numbers run to 161 with a gap): the worksheet and the .xlsx say
one thing, and every photo caption from the gap onward is one lower. The
caption exists for exactly one reason, and the docstring says so — *"so a
reader can go from any photo to its line and back"* — which is the thing it
stops doing the moment anything is deleted.

**Fix is the one line the table already uses:** take `item["line_no"]` and fall
back to position only when it is null.

Carrier-facing, and silent: nothing on the document says the numbers mean two
different things.

---

## 22. Saved people live in one browser, not on the account

**Status:** new, 2026-10-07. Owner's request, and he named the comparison:
*"Xactimate has all of this saved so once it's entered once a user can just
click on the dropdown and pull it up."*

**Where they live today.** The Estimator and Company header pickers on New
claim — and now on the Claim detail tab, which is the same form — are backed by
`localStorage` under `kevin.directory.v1`. There is no account-level route for
them (BACKEND-ASKS 33), so:

- a second machine shows empty dropdowns;
- a different browser, or a cleared site data, loses the list;
- a second person on the account never sees what the first one saved.

The claim itself is fine either way — it stores `estimator_name` and
`business_name` as plain strings — so nothing is lost when the list is. It is
purely that the convenience does not follow the user, which is exactly the
thing being compared to Xactimate.

**Asking for: saved PEOPLE on the account.**

```
GET    /v1/me/contacts            -> { people: [...] }
POST   /v1/me/contacts            -> create
PATCH  /v1/me/contacts/{id}       -> edit  (the licence number someone forgot)
DELETE /v1/me/contacts/{id}
```

Per person, matching what the form already collects: `name`, `company`,
`license`, `phone`, `email`. Nothing claim-scoped — this is a contact list, and
the claim keeps carrying its own `estimator_name` string so an export never
depends on a lookup.

**⚠️ We are deliberately NOT asking for a companies list, and want you to push
back if you think that is wrong.** The account already has ONE business profile
behind `GET/PATCH /v1/me` plus `/v1/me/logo`, and that profile — not the
claim's `business_name` — is what brands the exported PDF
(`letterheadLines(formFrom(me.data?.business))` in ExportPage). The owner
settled multi-firm branding explicitly on 2026-09-30: *"we can leave it as is.
I don't want to spend time building that out."* So a second, account-level list
of companies would be a rival source of truth for something that already has
one, and the likely outcome is a claim branded one way and a PDF branded
another.

If you agree, the Company header picker becomes a thin thing over the single
business profile rather than a list, and we will change the UI to say so. If
you think a list is right after all, say why and we will take it back to the
owner rather than guessing.

**Not urgent.** Nothing is broken and no data is at risk — a lost list costs
somebody five minutes of retyping. It is a parity gap, raised because the owner
asked for it by name.

---

## 21. Merge quality — the clusterer leaves half the pairs unmerged

**ADDENDUM 2026-10-07 — and now it OVER-merges too, on the same claim.**

A counter-example from the re-run, which matters because it points the opposite
way from the original complaint. Proposed **Set 03** holds three photos:

    20261005_144947.jpg   a blue Igloo cooler
    20261005_145003.jpg   a Pottery Barn label on a wooden panel
    20261005_145011.jpg   the edge of a wooden drawer

A 24-second span, and two different objects — the cooler is not the shelf. The
first and third are plausibly the same piece of furniture; the cooler was shot
between them while the adjuster walked past it.

This is not a bug in the AND-gate so much as the ceiling of a pure time window:
the original complaint was UNDER-merging (119 of 160 lines were single-photo, a
wide shot and its model plate landing as two lines), and this is OVER-merging,
from the same signal. **Tightening the window worsens one and loosening it
worsens the other**, so the two cannot both be fixed by tuning a threshold.

Worth knowing before anyone spends time on the threshold. The cost is also
asymmetric: an unmerged pair costs a duplicate line the adjuster deletes, while
an over-merged set costs ITEMS — one set promotes to at most one line, so Set
03 as proposed would turn three objects into one, and the two that vanish are
not flagged anywhere.


**Status:** new, 2026-10-06. Owner's report, now with numbers rather than a
feeling.

⚠️ **READ THE DATE BEFORE TUNING ANYTHING.** The owner has since told us the
engine is already being worked on backend-side. This claim was processed
BEFORE whatever is in flight, so the distribution below describes the engine
that ran on 2026-10-05 and may already be history. Do not move a threshold on
the strength of these numbers without re-measuring on a claim processed after
your current work lands — and if it is already fixed, this entry is a record
of what it used to do, not a request.

The owner's words: a wide shot of a TV and the next shot of its make and model
come back as two separate line items, *"almost 50/50"*.

**Measured on `robyn-beck-contents`, processed 2026-10-05** — 208 photos, 205
backing a line, 160 lines:

| photos on a line | lines |
|---|---|
| 1 | 119 |
| 2 | 37 |
| 3 | 4 |

So 41 lines are multi-photo and 119 are single. We cannot tell you from here
how many of those 119 *should* have been merged — that needs eyes on the
photos, and it is your clusterer's call — but the owner reviewing them puts it
near half, and a wide-shot/model-plate pair is the single most common capture
habit on a pack-out.

**Why it costs more than a tidy grid.** An unmerged model plate becomes its own
line item. That is a line the adjuster deletes (or worse, does not), a
duplicate of an item already counted, and — since the plate is a close-up of
text — usually one that prices badly or not at all. It also spends an item of
quota, at roughly $0.08 and a slot against the 2,000.

**What would help us help you:** the clustering gate is timestamp plus EXIF
proximity, and we surface none of its inputs. If the session payload carried
the gap that was measured between adjacent sets, we could show it in staging
and the owner could tell you where the threshold is landing wrong, with
examples, instead of describing it.

Not asking for a specific threshold change — you have the data and we do not.
Flagging that the current one is visibly loose at the owner's capture style.

---

## 19. Identify a photo Vision never saw — NOT a second look at one it did

**Status:** new, 2026-10-06. Owner's request, and the framing matters because
it looks like something rule 23 forbids and is not.

**Rule 23 is not in question.** *"A misidentification after the run is
corrected by editing the worksheet row, NOT by a second Vision call."* We are
not asking to overturn that and would argue against it: re-running Vision on an
item it has already read, hoping for a different answer, is a slot machine.

**The case here is a photo Vision NEVER RAN ON.** A set reclassified `context`
or `duplicate` promotes to zero line items, so its photos are never identified
at all. There is no identification to correct, because there is none.

**What an adjuster can do today**, now that the Photos tab can promote one of
these to a line (shipped our side): the photo becomes a blank row, they type a
description, and `…/reprice` prices from that text. It works. But the
description is a human's guess from a thumbnail, and
`/v1/claim_items/{row_id}/reprice` is explicit that *"the worker skips
Vision/Lens and runs that text through the SAME SerpApi"* — so the one thing
that reads a model plate off the box never gets a look at the box. On a
3-Leg Neodymium Midrange Speaker the difference between Vision's reading and
"speaker" is the difference between a priced line and a manual one.

**Asking for:** `POST /v1/claim_items/{row_id}/identify` — run the same Vision
pass `/staging/process` runs, over the photos already attached to that row,
filling `description` / `make_mfr` / `model_number` / `category` and pricing
from the result.

**Three things we would build it against, offered so you do not have to ask:**

1. **Make it rule-23-safe BY CONSTRUCTION, not by policy.** Refuse (409) when
   the row already carries a Vision-derived identification. Then the endpoint
   can only ever act where Vision has not run, and no future screen can quietly
   turn it into a re-roll button. We would rather have the narrow route than a
   general one with a convention attached.
2. **Charge it.** It is Vision plus the usual two vendor searches, so it costs
   what an item costs and should consume quota exactly like one (rule 9c:
   the counter records items produced). We will render the cost before the
   click.
3. **One row at a time.** No batch. A bulk re-identify over a claim is how an
   accidental click spends a hundred items of someone's allowance.

**Not blocking.** The promote-and-describe path works and shipped today; this
makes it good rather than possible. If the answer is no, say so and we will
stop designing around it — the current flow is honest, just worse.

---

## 18. `ClaimPhoto` cannot say whether a photo was SET ASIDE or just not processed

**Status:** new, 2026-10-06. One field.

`GET /v1/claims/{id}/photos` returns `state` (attached · staged · unattached)
and `status` (uploaded · extracted · clustered · promoted). Neither says what
happened to the photo's SET.

A photo whose set an adjuster excluded — reclassified `context` or `duplicate`
— keeps `state: "staged"`, `status: "clustered"` after processing, because an
excluded set promotes to zero line items. That is **byte-identical** to a photo
in a session nobody has processed yet. Two very different situations, one
payload.

So the Photos tab was captioning deliberately-excluded photos *"Waiting in
staging — not processed yet"*, which is wrong twice: they are not waiting, and
there is nothing left to process. The owner found it by opening staging and
seeing the same photos greyed out and marked excluded. We have changed the copy
to cover both cases rather than assert the wrong one, but it now says less than
it should, because it is all we can honestly say.

**Asking for the set's classification on the photo**, whichever shape suits:

- `group_kind: "item" | "context" | "duplicate" | null` (null when it is not in
  a set), or
- a derived `excluded: true` alongside the existing `status`.

Either lets the tab say *"Set aside as a duplicate"* versus *"Not processed
yet"*, and lets it offer the right action for each.

**Not asking for `reason` on this payload.** It can carry an item name, and the
Photos tab is post-Vision so it could legitimately show one — but staging
cannot (rule 23), and one field that is safe on one screen and not on another
is how it ends up on the wrong one. The kind is a classification, not an
identity, and it is all the tab needs.

---

## 17. `limit` is clamped silently, and three screens believed the number they asked for

**Status:** new, 2026-10-06. Small change, and it would have turned a
three-screen bug into a five-minute one.

`GET /v1/claim_items` clamps the page size without saying so:

```python
# main.py, list_claim_items
limit = max(1, min(limit, CLAIM_LIST_MAX_LIMIT))   # CLAIM_LIST_MAX_LIMIT = 100
```

A request for `limit=500` returns **200 OK** with 100 items and a `count` of
161. Nothing in the response says it was reduced. It is indistinguishable from
a complete answer unless the caller happens to compare `items.length` against
`count` — and a caller who asked for 500 has no reason to think they should.

**What it cost us.** Three screens asked for 500 and believed it:

- **Photos tab** — builds its line-number map only when every item is present,
  deliberately, so it never prints a wrong line number. Past 100 items that
  guard could never be satisfied, so the map was empty: every tile read
  "Photo 6237" instead of "Line 0045", and the grid could not be sorted into
  worksheet order. Two separate fixes were shipped and silently defeated by
  this before the cause was found.
- **Claim overview** — rollups computed over the first 100 rows.
- **Holdback recovery** — `recoveryTotals` sums `depreciation_amount` across
  the lines it holds. On a 161-line claim it summed 100 of them, so the
  withheld figure an adjuster reads before asking a carrier to release
  depreciation was understated, with nothing on screen suggesting it.

That last one is why this is worth your time: a money total quietly computed
over part of a claim is wrong in the way nobody catches by looking at it.

**Fixed our side** — one `fetchAllClaimItems` that pages at the real limit.
Not asking you to raise the cap; 100 is sensible.

**Asking for the clamp to be audible**, either way round:

1. **`422` on an over-limit request**, saying the maximum. Loudest, and it
   cannot be ignored. It would break any caller currently asking for more —
   which is the point, since those callers are already wrong.
2. **Or a flag on the response** — `limit_applied: 100`, or `truncated: true`
   — so a caller can see the reduction without diffing two fields.

Either is fine. What does not work is the current silence. Same question for
any other list route that clamps: `/v1/claims`, `/v1/admin/accounts`,
`/v1/claims/{id}/events`, `/v1/jobs/failed`. We have already been bitten once
by `/v1/jobs/failed` returning a per-page `count` the System screen read as a
total, reporting "50 failed jobs" when there were 79 — same family of bug.

---

## 16. Does the engine still route comps by retailer? — NO. IT IS DISPLAY ORDER.

**Status:** **answered 2026-10-05.** It is display ORDER, not routing: the
lists say what order sources are shown in for a category, not where a comp is
fetched from. **Rule 10 is intact** — one unified comp source, no per-retailer
scrapers, nothing to reintroduce.

So the screen was the problem, not the config. "Comp routing · 9 categories",
on the one surface whose job is to answer "why did that line price like that?",
was an answer and a wrong one: an admin reading it would have concluded a
Furniture comp came from Wayfair because the table said so. Retitled **"Comp
source order"** with a line underneath saying it is not where comps come from.

**Original question follows.** A question, not a request — one line answers it.

`/admin/platform` renders a **"Comp routing · 9 categories"** table straight
from `GET /v1/depreciation-rules`: Furniture to Wayfair / West Elm / CB2 /
Pottery Barn, Jewelry to Blue Nile, Art to 1stDibs / LiveAuctioneers / eBay,
everything else to Google Shopping / Amazon / Walmart / Target.

Domain rule 10 says source-priority-by-retailer routing was **scrapped** when
the backend consolidated onto one comp source, and that there are no per-store
adapters. So one of two things is true:

- the engine really does route by retailer, and rule 10 is out of date; or
- that config is dead and the endpoint is still serving it, in which case an
  admin reading the screen believes something false about how a price was
  found.

Which is it? If it is dead we will stop rendering it. Nothing customer-facing
is affected either way — rule 10's vendor-naming ban covers customer surfaces
and this screen is internal — but "why did that line price like that?" is the
whole job of that screen, so it should not answer it wrongly.

---

## 15. Revenue needs ONE rollup endpoint — SHIPPED BEFORE WE SENT IT

**Status:** **done, found live 2026-10-05.** `GET /v1/admin/revenue` exists and
returns the shape below almost exactly: `mrr_cents`, `mrr_previous_cents`,
`mrr_change_pct_mom`, `arr_run_rate_cents`, `mrr_by_plan[]`,
`net_new_mrr_cents`, `new_count`, `churned_count`,
`net_revenue_retention_pct`, `failed_payments[]`, `enterprise_contracts[]` and
a `one_time` block — plus `stripe_mode`, which answers question 2 below by
saying out loud that these are test-mode numbers. `GET /v1/admin/limits` came
with it. Nothing to send; we are building the screen against it.

The original ask is kept below because its two questions are still worth an
answer, and because the "we asked for something that already existed" lesson is
worth not repeating — check `openapi.json` before writing the next one.

**Original status:** new, 2026-10-05. Owner asked when the remaining admin screens get
built. Accounts and Support are waiting on `feat/admin-accounts`; Revenue is
waiting on something that does not exist at all, so it is worth asking for now.

**Where it stands.** The live API has 86 routes and the only billing ones are
`/v1/billing/checkout`, `/v1/billing/credits/checkout`, `/v1/billing/portal`
and `/v1/webhooks/stripe` — all customer-side. Stripe holds the truth and
nothing rolls it up, so the Revenue screen has nothing to render.

**Asking for:** `GET /v1/admin/revenue` (admin only), one response, all money
in cents, so the screen does no arithmetic of its own:

- `mrr_cents`, `mrr_change_pct_mom`, `arr_run_rate_cents`
- `mrr_by_plan`: `[{plan, mrr_cents, account_count}]` — Pro and Enterprise
- `net_new_mrr_cents` with `new_count` and `churned_count` for the period
- `net_revenue_retention_pct`
- `failed_payments`: `[{user_id, email, plan, amount_cents, failed_at,
  attempt_count, next_retry_at}]` — the queue an owner acts on
- `enterprise_contracts`: `[{user_id, account_name, annual_value_cents,
  volume_label, renews_on, status}]`

**Two things we need you to settle rather than guess at:**

1. **Comped and Internal accounts must be excluded from every MRR, ARR, net-new
   and NRR figure**, by construction rather than by a filter we remember to
   apply. They carry `mrr: 0` in the design for exactly this reason. Please
   confirm that is how the rollup treats them.
2. **What one-time streams actually exist in Stripe today?** The design screen
   shows a "Services & paywall · last 30 days" table listing done-for-you
   engagements and $49 client-share unlocks. The DFY price has since changed
   ($750 minimum plus marginal per-line bands, rule 9d) and we are not confident
   the $49 share paywall is a real product rather than a stale mock. Credit
   purchases at $0.75/item ARE real. Rather than us inventing the shape: tell
   us which one-time charge types exist, and we will render those. Whatever
   they are they stay OUT of MRR/ARR/NRR, which track subscriptions only.

No write routes wanted here. "New invoice" on the Enterprise card stays static
until there is a flow behind it.

---

## 14. A mattress depreciates on the wrong life — ANSWERED, AND WE ASKED FOR THE WRONG FIX

**Status:** **answered 2026-10-05, and our fix was wrong.**

**Do not add a mattress line at 8-10 years** — the backend's answer, and it is
right. The owner's schedule already files mattresses, mattress pads and pillows
under **`Linens & Softgoods > All Other Linens & Softgoods` (10 years)**, and
the backend now routes typed/imported items there. We asked for a new row
because we could not find a mattress by searching for the word; it was in a
line whose name does not contain it.

**`rules` and `schedule` are not two competing truths**, which is the part we
got wrong in the follow-up. The life applied follows the item's `category`: if
that string equals a `schedule` line id, that line's life applies; otherwise
`rules[category]` does. One resolution order, not two tables disagreeing.

**What is still true, and is now the owner's call:** photographed items carry a
CLASS name, so they take the class life — a photographed mattress is classed
`Furniture` and depreciates on **15 years** (the 66.6% at age 10 that started
this), while the same item typed in lands on the Linens line and depreciates on
**10**. Same object, two answers, decided by how it got into the claim. The
backend says the owner is deciding whether to move photographed items onto
schedule lines; until he does, that gap is live.

**Done on our side:** `/admin/platform` now shows BOTH lists with the
resolution order stated between them, rather than the 87-line schedule alone —
which could not answer "why did that line depreciate like that?" for any
photographed item.

**Original report follows.** Owner found it: entered **10 years** on a mattress
and got **66.6%** back, and said the expected life looked too long.

**He is right, and the arithmetic names the cause.** From the live
`GET /v1/depreciation-rules` (30 classes):

- `Furniture` -> `useful_life_years: 15`. 10/15 = **66.6%**. That is the number.
- `Bedding & Linens` -> `useful_life_years: 5`. 10/5 = 200%, clamped to
  **100%**, ACV **$0.00**.

Those are the only two classes a mattress can land in, and nothing in the list
is a mattress: no Mattresses, no Beds, no Bedroom. So the same item is either
66.6% depreciated or worthless at ten years old, a spread of the entire
valuation, decided by which of two wrong boxes it falls into.

**The detailed schedule does not rescue it, and the two disagree.** The same
response carries `schedule`, 87 PCS sub-lines across 30 categories (what
/admin/platform renders). No mattress line there either; the nearest homes are

| schedule line | life |
|---|---|
| `Furniture — Home & Office > All Other Furniture Items` | **20 y** |
| `Furniture — Home & Office > Upholstered Furniture` | 10 y |
| `Linens & Softgoods > Quilts` | 20 y |
| `Linens & Softgoods > All Other Linens & Softgoods` | 10 y |

A mattress falling to "All Other Furniture Items" depreciates on a **20-year**
life -- further from the truth than the 15 the owner saw. And note that
`rules["Furniture"]` is 15 while the Furniture sub-lines it stands for run 10
to 20, so the single-word class is an average of sub-lines a mattress belongs
to none of. Whichever vocabulary an item is tagged in changes its answer.

**It is not stable either, which is how we found it.** The SAME photo file
(`loss/w480/mattress.jpg`) has been classed both ways by the live engine:

| run | class | life | depr at age 10 |
|---|---|---|---|
| earlier QA claim `test-b-append` line 0018 | Bedding & Linens | 5 | 100% |
| `retest-mattress-1` / `-2` (after build 464cc13) | Furniture | 15 | 66.6% |

Build 464cc13 has pinned the identification, so runs are consistent *now* --
both retest runs agree exactly (see the retest results we sent separately).
But the two classes it has used sit on opposite ends of the schedule, and the
pinning froze whichever one it happened to pick.

**Two things we think are needed, and the second matters more:**

1. **A mattress line with a life to match, in BOTH vocabularies.** Industry
   useful life for a mattress is about 8-10 years, which is none of 5, 15 or
   20. It needs a `rules` class and a `schedule` sub-line (`Furniture — Home &
   Office > Mattresses & Box Springs` would sit naturally), plus whatever the
   classifier picks labels from.
2. **A look at how many other items have no right box.** A mattress is not an
   exotic item; it is in a large share of residential contents claims. If it
   has no home in a 30-class schedule, the question is what else does not --
   and the failure is silent, because a wrong class still returns a confident
   percentage. Nothing in the payload says "this class is a poor fit".

**What the frontend will not do about it:** anything. Per rule 20 the UI does
not derive or correct a class, and per rule 13 it renders the percentage as it
comes, including a clamped 100% and a $0.00 ACV. An adjuster can override the
class by hand, and that is the only workaround we have.

---

## 13. Sales tax rounds half-DOWN on a line and half-UP in the rollup, so the tax column does not foot

**Status:** new, 2026-10-04. Found in an end-to-end test, claim
`test-b-append` (21 lines, 8.75% Suffolk). Small, but it lands in the one
document that gets added up by somebody else.

**What the claim says.** `total_tax` = **$825.35**. Summing the 21 lines'
own `tax` values gives **$825.31**. Four lines are each a cent light:

| # | Ext. Cost | ext x 0.0875 | line `tax` | half-up |
|---|---|---|---|---|
| 0012 | 30.00 | 2.625 | **2.62** | 2.63 |
| 0017 | 5034.00 | 440.475 | **440.47** | 440.48 |
| 0018 | 2414.00 | 211.225 | **211.22** | 211.23 |
| 0021 | 358.00 | 31.325 | **31.32** | 31.33 |

Every one is an exact half-cent, and every one goes down. Recomputing each
line as `round_half_up(ext * rate)` and summing reproduces `total_tax`
**exactly** ($825.35) -- so the rollup is already half-up and only the
per-line value is not. Two rounding modes, one codebase.

The cause looks like Python's float `round()`: 2.625 is exactly representable
and banker's rounding takes it to the even 2.62, while 440.475, 211.225 and
31.325 are stored a hair below their decimal value and round down for that
reason instead. Different mechanisms, same direction.

**Why it is worth a fix rather than a shrug.** Rule 18 puts tax on every line,
and the .xlsx carries static values (no formulas) -- so an adjuster or a
carrier who sums the Sales Tax column in Excel gets a number that disagrees
with the total Kevin printed. It scales with line count, not with amount: 4
cents on 21 lines, and an estate runs hundreds to thousands.

RCV + Tax and ACV inherit it: they are built from the rounded tax, so the
same four lines carry the cent forward, and the RCV and ACV totals are each
4 cents above the sum of their own column.

**What we are asking for:** per-line money through `Decimal` with
`ROUND_HALF_UP`, which is what the rollup already effectively does and what
sales tax conventionally uses. The frontend reads all of this verbatim and
will not patch it -- `computeACV()` was deleted precisely so there is one
answer, and it is yours.

**Not asking** for the existing rows to be rewritten. Lines already exported
cite numbers a carrier has seen; a silent restatement is worse than a cent.
New lines being right is enough, unless you would rather do both.

---

## 12. Self-serve Done-for-you: quote before work, deposit, balance — NEEDS THE OWNER IN THE BACKEND SESSION

> **AMENDED 2026-10-22, owner — the price changed; read this before the rest.**
> The **$199 setup fee is gone**. The price is now **`max($750, marginal line total)`**,
> with a fifth band: 1,001+ at **$3.00** (or a custom volume rate). **The deposit is the
> $750 minimum** (owner, 2026-10-24) and the balance is `final_total − 750`; the body
> below now reads that way. New asks on top of what follows: a **pricing config
> table** (`minimum_fee`, `tier_start`, `tier_end`, `per_item_rate`, `active`,
> `effective_date`) that quotes snapshot; **admin overrides** with a required reason, audited;
> quote **status** `draft|sent|accepted|declined|expired`; the **invoice counts promoted
> items only**, capped at the quote; and **analytics** events for requested, sent, accepted,
> declined and delivered, each with photo, set, quoted and final counts. Boundary tests to port:
> `scripts/test-dfy-pricing.mjs`. Full audit, schema and the proposed internal DFY desk:
> `DFY-PRICING-PLAN.md`.

### THE BRIEF — what to ship (2026-10-26). Supersedes the asks further down where they differ.

Two things the older text below does not know: the **site-visit fee** (added
2026-10-24) and that the **internal DFY desk ships before self-serve**. Phase 1
alone unblocks the admin screen. The older sections stay as background — the
homeowner intake, the 14-day expiry and the comped-account decisions all still
hold.

#### Phase 1 — the internal DFY desk (ship first)

**1. One pricing function, integer cents, config-driven.**
`dfy_price(lines, visits, config) -> {breakdown[], line_total, visit_total, minimum_applied, total}`

- `line_total` = marginal sum over bands: 1–100 $5.00 · 101–250 $4.50 ·
  251–500 $4.00 · 501–1,000 $3.50 · 1,001+ $3.00.
- `visits` = `ceil(lines / 300)` when Kevin shoots the site, else 0.
- `total` = `max(750, line_total + visits × 275)`. **The minimum wraps the
  whole sum** — the visit fee never stacks on top of the floor.
- Config tables, no constants in code:
  `dfy_pricing_bands(tier_start, tier_end NULL, rate_cents, active, effective_date)` and
  `dfy_pricing(minimum_fee_cents, visit_fee_cents, items_per_visit, effective_date)`.
- Port `kevin-frontend/scripts/test-dfy-pricing.mjs` verbatim: every boundary,
  price(n+1) ≥ price(n) from 1 to 5,000, and the worked totals (400 → $1,775,
  401 → $1,779, 20 lines shot → $750, 400 lines shot → $2,325).

**2. Quote record — `dfy_quotes`.**

| Group | Fields |
|---|---|
| Customer | `first_name`, `last_name`, `email`, `zip` (required); `phone`, `street` (optional) |
| Job | `claim_name`, `loss_type`, `estimated_scope`, `notes`, `we_shoot: bool` |
| Counts | `photo_count`, `set_count` (kind = item only; context and duplicate excluded), `quoted_lines` (= `set_count` unless staff edit it) |
| Pricing snapshot | `config_snapshot` (bands and fees used, frozen so a later price change never restates a sent quote), `breakdown`, `computed_total` |
| Override | `override_total`, `override_reason` (required when set), `final_quote_total` = override or computed |
| Lifecycle | `status ∈ draft · sent · accepted · declined · expired`, `expires_at` (sent + 14 days), `claim_id` |
| Delivery | `final_lines` (promoted items only), `final_total` |

`final_total = max(750, min(dfy_price(final_lines), final_quote_total))` — the
quote is a ceiling the invoice cannot pass.

**3. Claim and staging — decide one. Frontend recommends (a).**

- **(a)** Creating a quote also creates a claim under the **comped internal DFY
  account**, with its own staging session. All of staging (upload, extraction,
  clustering, merge/split/reclassify) is reused unchanged, and nothing lands in
  a stranger's account — which is what "no claim until the deposit clears"
  protected. Needs the comped account's id, kept out of quota and revenue
  rollups.
- **(b)** A pre-claim staging session owned by the quote. New upload and
  cluster routes — the bigger job.

**4. Endpoints, all admin-gated (`admin` / `owner`).**

| Endpoint | Does |
|---|---|
| `POST /v1/admin/dfy/quotes` | Create a draft with intake fields → `{id, claim_id, staging_session_id}` |
| `GET /v1/admin/dfy/quotes?status=` | List |
| `GET /v1/admin/dfy/quotes/{id}` | The record above, plus live `extraction_status`, `clustering_status` and `excluded_set_count` from staging |
| `PATCH /v1/admin/dfy/quotes/{id}` | Intake fields, `we_shoot`, `quoted_lines`, override + reason. Returns the recomputed quote. |
| `POST /v1/admin/dfy/quotes/{id}/recount` | Re-read `set_count` from staging and reprice. Draft only. |
| `POST /v1/admin/dfy/quotes/{id}/status` | `{to, note?}` for sent, accepted, declined. Expired is set by a sweep. Accepted freezes the ceiling. |
| `GET /v1/admin/dfy/quotes/{id}/history` | Audit trail: who, when, field, old → new, reason. Every override and status change writes here. |

**5. Analytics events.** `dfy_quote_requested`, `dfy_quote_sent`,
`dfy_quote_accepted`, `dfy_quote_declined`, `dfy_quote_expired`,
`dfy_delivered` — each carrying `photo_count`, `set_count`, `quoted_lines`,
`quote_total`, `final_lines`, `final_total` and `variance`.

#### Phase 2 — self-serve and payment (not needed for the desk)

6. **Public routes.** `POST /v1/dfy/quotes` — anonymous intake with the same
   upload chunking and `rejected[]` enum as staging. `GET /v1/dfy/quotes/{id}` —
   the client's view: counts, breakdown, total, status, expiry. Nothing else.
7. **Deposit.** `POST /v1/dfy/quotes/{id}/accept` → a Stripe Checkout session
   for **$750** through the existing `price_data` helper. The webhook, not the
   browser return, moves the quote to accepted.
8. **Balance.** On delivery, mint the share link priced at `final_total − 750`;
   when that is $0 the link has no paywall.

#### What the frontend needs back

1. The **(a) / (b)** decision.
2. The **comped DFY account id**.
3. The exact response shape of **`GET /v1/admin/dfy/quotes/{id}`** — the admin
   screen is built against it.

#### Background (2026-10-02 onward)

**Status:** new, 2026-10-02. Owner's design. This is a flow, not an endpoint,
so it is worth agreeing the shape before anyone builds a piece of it.

**What the client does.** Drops a `.zip` (or pastes a Drive link) with no
account. Clustering runs. They get back a quote: the marginal line price for
the number of sets, or the $750 minimum if that is higher. They accept, pay a
$750 deposit, we build, and the balance is collected on delivery.

**Why the set count is the right number to quote on.** Clustering is pre-Vision
and costs us nothing to run, and a set becomes **at most** one line — a context
or duplicate set promotes to zero. So the set count is a CEILING the final
invoice cannot pass, which is what makes a per-line price acceptable to someone
who cannot count the lines themselves. The page now promises exactly that, so
the quote must be computed from sets and the invoice must never exceed it.

**The pricing is already written and tested on our side.**
`src/lib/dfy-pricing-rules.ts`: marginal bands ($5.00 first 100, $4.50 to 250,
$4.00 to 500, $3.50 to 1,000, $3.00 past that), a `$750` minimum applied by
`max()`, integer-cent arithmetic, and `scripts/test-dfy-pricing.mjs` asserting
the price never falls at any count from 1 to 5,000. Port it or call it — but it should exist once, and if the
server recomputes independently the two will disagree on a cent eventually.

### What we think we need from you

1. **An anonymous intake bucket.** A pre-claim upload that needs no account:
   `POST /v1/dfy/quotes` with files (or a Drive URL), returning a quote id. It
   has to tolerate a 2 GB zip the same way the authenticated path does — chunked
   client-side, duplicates reconciled, the same `rejected[]` enum.
2. **Cluster without pricing.** The existing clusterer, stopping before Vision,
   so a quote costs us compute and no vendor spend. `GET /v1/dfy/quotes/{id}`
   returns `photo_count`, `set_count`, status.
3. **The quote record itself** — set count, the computed total, and the
   **ceiling**, frozen at acceptance so a later re-cluster cannot raise it.
4. **Deposit checkout.** `POST /v1/dfy/quotes/{id}/accept` → a Stripe Checkout
   session for **$750, the minimum** (owner, 2026-10-24). Every job owes at
   least that, so the deposit is never refundable on size grounds -- a quote
   that comes in at the minimum is paid in full here. `services/payments.py` already builds sessions with ad-hoc
   `price_data`/`unit_amount`, so **no new Stripe price object and no dashboard
   work** — the same helper covers the deposit and the balance.
5. **Promotion to a real claim** on payment, via the webhook rather than the
   browser return (the portal already does it this way).
6. **The balance.** We would rather reuse the share-link paywall than build a
   second payment surface: the finished claim goes out as a share link priced at
   `final_total − 750`, and paying unlocks the files. `final_total` is
   `min(price(final_lines), quoted total)` and never below $750, so the balance
   is never negative; when it is **zero** the link goes out with no paywall. That machinery exists
   (`/v1/claims/{id}/share`, `/p/{token}/checkout`, unlock on webhook). The only
   new part is setting that price from the quote.

### Three things the owner has now decided

- **No claim exists until the deposit clears.** The quote holds the photos; the
  claim and worksheet are created when the $750 deposit is paid. Nothing half-built sits
  in a stranger's account.
- **The invoice caps at the quote.** If a hand-added line pushes the final count
  past the ceiling, we eat the difference — we promised a ceiling in writing.
- **A quote stands for 14 days.** Deliberately not shorter: a client whose quote
  lapses just re-drops the same zip and gets the same number, so a tight expiry
  only adds a round trip.

### The client is a HOMEOWNER, not an adjuster

This is the part that changes the data model rather than the flow. A
done-for-you client is typically the insured, and must not be asked for the
intake an adjuster fills in — no carrier, no policy number, no policy form, no
date of loss, no preparer fields.

**Collected: first name, last name, address, phone, email. Only NAME and EMAIL
are required.**

Both consequences of that are now decided (owner, 2026-10-03):

1. **ZIP IS REQUIRED**, as the one address field. `claims.tax_rate` is nullable
   and `_compute_tax` returns None when it is unset, so an addressless claim
   prices every line tax-free and the Sales Tax column comes out empty — honest,
   but it understates what the client is owed, and tax is real money in their
   favour. The ZIP is what resolves the rate. So: **name, email and ZIP
   required; first/last name split, street address and phone optional.**
2. **The claim is created under a COMPED INTERNAL ACCOUNT.** Quota is per owner
   and a homeowner has none, so DFY work runs on an account with no ceiling,
   billed to us rather than metered. Tell us the account id and we will show no
   quota UI for it, and keep it out of revenue rollups the way comped and
   internal accounts already are.
3. **The Kevin letterhead on the client's PDF stays, deliberately.** The
   business profile on that account is ours, so a homeowner who hands the
   worksheet to their own adjuster is handing over a Kevin-branded document.
   The owner's call: that is top-of-funnel awareness, not a leak.

### What we will build when the shape is agreed

The drop-and-quote screen, the accept/deposit step, and the delivery view with
the balance. None of it is worth starting before the quote record exists,
because every screen is a view of it.

---

## 11. The trial renews every month — it should be 250 LIFETIME — NEEDS THE OWNER IN THE BACKEND SESSION

**Status:** new, 2026-10-02. Owner's decision, and it changes what a free
account costs us in aggregate.

**What happens today.** `services/quota.py` sets `PLAN_INCLUDED_ITEMS["trial"]
= 250`, and `current_period()` lazily creates a `billing_periods` row per
calendar month with `included_items` snapshotted from the plan. A trial account
therefore gets **a fresh 250 every month, indefinitely**, without ever being
charged. At ~$0.08 an item that is ~$20 a month, per account, forever, and it
grows with every signup that never converts.

**What the owner wants:** 250 items **for the lifetime of the account**, not per
cycle. The trial ends when the 250th item is produced and never refills; the
only ways past it are Pro or credits.

Note the marketing has always described it this way — /pricing says "your
**first** 250 line items" and "what happens when I use up the 250 items?" — so
this is the implementation catching up to the offer, not a change to it.

Four things we need pinned down, because the frontend renders them:

1. **Where the lifetime count lives.** A sum over the account's
   `billing_periods.items_used` works until a period is deleted or a plan
   changes mid-cycle; a counter on the plan row is harder to get wrong. Either
   way `/v1/me`'s `quota` block needs `items_used` and `items_remaining` to mean
   *lifetime* while `billing_state` is `trial`, or the usage meter will reset on
   screen on the 1st of the month.
2. **`period_end` on a trial.** It currently drives "renews" language. If the
   pool never renews, send it null for trials, or tell us to ignore it — we have
   just changed the Billing strip to say "one pool" rather than "per month", and
   a renewal date beside that reads as a contradiction.
3. **What happens on upgrade.** Converting to Pro should start a clean 2,000
   period rather than inheriting a spent trial counter. Confirm, since the
   lifetime counter would otherwise follow them.
4. **Credits on a trial.** Rule 9c sells overage credits at $0.20; if a trial
   user can buy them, the lifetime cap has a paid escape hatch and the copy
   should say so. If they cannot, buying credits must surface as "upgrade to
   Pro" rather than failing.

Existing trial accounts that have already consumed several months of 250s are a
one-time migration question — our vote is to count only what they have used
rather than retroactively locking anyone out, but it is your data.

**Backend's findings, 2026-10-03, before building:** `set_plan` on upgrade
already starts a fresh period at `items_used = 0` (question 3 answered, nothing
to change), and `POST /v1/billing/credits/checkout` has **no plan check**, so a
trial user can buy credits today (question 4 answered). That second one is left
as it is for now and put back to the owner: a trial that can buy credits is
pay-as-you-go without subscribing, which is a pricing decision rather than an
implementation detail. **OPEN QUESTION FOR THE OWNER.**

---

## 10. Line numbers must survive a delete — BUILT (26eb4c2), AWAITING DEPLOY

**Status:** **built by the backend 2026-10-03** as `26eb4c2`, migration
`0062_line_no.sql`: the counter lives on `claims.next_line_no`, an insert
trigger assigns it, it is never reused, and existing claims are backfilled in
id order. `line_no` rides on `ClaimItemSummary` for both list and detail.
**Not yet on production** — checked the live sample claim on 2026-10-03 and the
field is absent from the payload entirely, so the worksheet is still numbering
by position (correctly, via the fallback). Legacy rows with a null `created_by`
keep `line_no` null, which is exactly why the fallback is all-or-nothing: a
claim holding both would otherwise mingle two schemes.

This settles the open question in **BACKEND-ASKS 29**, which laid the problem out and ended "happy to render whatever you land
on". The owner has landed on it: **numbers stay stable across deletes.**

Today both sides derive the number from POSITION — `enumerate(items, start=1)`
in `services/export.py`, and `numberRows` (id-ascending, `index + 1`) in the
worksheet. There is no `line_no` column on `claim_items`. So deleting a row
shifts every row beneath it up by one, and a carrier holding an exported
schedule has numbers that now point at different items.

**What we need: a `line_no` assigned at item creation, never reused, returned
on the list and detail payloads.** That is the same behaviour rule 22(b)
already describes for appends — "numbering continues, session 2 starts at
#0045" — extended to deletes, which is the case the rule was written about in
the first place ("an export already sent to a carrier cites those numbers").

Two details that decide whether it actually works:

- **Never reused, and never renumbered.** Deleting #0002 leaves a gap, and the
  gap is the point: it is evidence the line was removed, and it keeps every
  other number pointing where the carrier thinks it does.
- **Backfill the existing claims** in id order, so numbers do not jump the
  first time a live claim is reloaded.

The frontend cannot do this alone and should not try: if the UI invented a
stable number it would disagree with the export, which is worse than both
being wrong the same way. `numberRows` will read `line_no` and fall back to
position while the field is null, so the change can land without a flag day.
The delete confirmation's warning comes out on the day it does.

---

## 9. `vendor_watch` has been reporting "unreadable" — ANSWERED (698dd9c)

**Status:** **answered 2026-10-03.** Our reading (14:56Z on the 29th) predates
`698dd9c` from the same day: the status page is intermittent rather than broken,
so the check now retries once and the heartbeat carries `reason` (`http_503`, a
timeout string) and `impact: "none: the breaker and control search are
unaffected"`. The status stays `unreadable` when both attempts fail, so the row
still flags — which is right, and now it flags with its own explanation beside
it: the System screen renders `reason` and `impact` on the row rather than
leaving them in the expandable JSON, because an amber row with no context read
as an outage. Not yet verified on production.

The original report follows.

`/v1/jobs/health` on the admin System screen:

```json
{"job": "vendor_watch", "last_status": "unreadable", "runs_total": 1971,
 "last_detail": {"error": "status page unreadable", "status": "unreadable",
                 "checked_at": "2026-09-29T14:56:58Z"}}
```

Last run a minute before we looked, so it is running fine — it just cannot read
what it went to read. The other three scheduled jobs are `ok`, `jobs_degraded`
is empty, pricing reads `ok` and the search canary is returning 40 comps a
probe, so **nothing is wrong with pricing right now**. That is rather the point:
the watcher whose job is to notice when something goes wrong with the vendor has
not been able to see the vendor's status page, and the only surface that says so
is one admin row.

Worth knowing either way: if the vendor changed their status page, the check
needs updating; if it is expected (an anti-scraping block, say), it may be worth
reporting as `skipped` rather than `unreadable`, so the row stops looking like a
fault. We render `last_status` verbatim and flag anything that is not `ok`, so
whatever you call it is what the screen will say.

---

## 8. `PUT /v1/me/logo` cannot be called from a browser — DONE

**Status:** raised 2026-09-27, **shipped by the backend 2026-09-28**. Verified:
the PUT preflight now returns 200 with `access-control-allow-methods: GET, POST,
PUT, PATCH, DELETE, OPTIONS`, and a 1,053-byte PNG uploads end to end and lands
on the PDF. The backend also added a test deriving the allowed-method list from
the route table, so a future PUT route cannot ship unreachable.

The letterhead route is `PUT`, and the API's CORS config does not allow PUT:

```
main.py:552  allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"]
```

Measured against the live API today:

```
OPTIONS /v1/me/logo   Origin: https://www.kevin.co
                      Access-Control-Request-Method: PUT
-> 400 Bad Request
   access-control-allow-methods: GET, POST, PATCH, DELETE, OPTIONS
```

The same preflight with `PATCH` returns 200. So the browser refuses the upload
before it is sent, `fetch` rejects with a bare "Failed to fetch", and the
adjuster is told nothing useful about a file that was perfectly fine. Confirmed
end-to-end: picking a valid 180x48 PNG in Settings → Business fails this way
every time.

**Please add `"PUT"` to `allow_methods`.** The route itself is right — PUT is
exactly what "an account has ONE logo and re-uploading replaces it" means, and
it should not have to become a POST to be reachable.

The frontend now names this cause instead of printing "Failed to fetch"; that
branch stops being reached the moment PUT is allowed, with no frontend change.

---

## 7. `X-Export-Preview` is invisible to the browser — DONE

**Status:** raised 2026-09-27, **shipped by the backend 2026-09-28**. Verified
on a live response: `X-Export-Preview: true` now reads through from the browser.
The null handling stays as written — the header can go missing for other
reasons, and null means "no information", never "it stamped".

The export route echoes **`X-Export-Preview: true|false`**, and the docstring
says why: "A mistyped query param (`?previw=true`) is dropped by the framework
without a word, and no server-side check can catch that." Exactly right — so we
read it.

We cannot. CORS hides any response header that is not in
`Access-Control-Expose-Headers`, and `main.py:564` lists
`X-Request-ID`, `Content-Disposition`, `X-Export-Contents`, `X-Export-Photos` —
not `X-Export-Preview`. Measured against the live API on 2026-09-27 from
kevin.co: a `?format=pdf&preview=true` response arrives with
`content-disposition, content-length, content-type, x-export-contents,
x-request-id` and nothing else. `headers.get('X-Export-Preview')` is null.

**Please add `"X-Export-Preview"` to that list.** One string, same reasoning as
`X-Export-Contents` beside it: a header the client cannot read verifies nothing.

We have shipped the safe reading in the meantime — a null echo is treated as *no
information*, not as "it stamped", because a false alarm under every successful
preview is worse than silence. Once the header is exposed, the check starts
working with no frontend change.

While you are in there: the same call is the one that carries `?letterhead=`.
That one we can verify by eye (a branded PDF is bigger), so it is not urgent —
but if an `X-Export-Letterhead` echo is cheap, it closes the same hole.

---

## 6. Pricing has been `degraded` for six days, and the demo blames the listings — PARTLY RESOLVED

**Status:** raised 2026-09-20. **Checked 2026-09-26: `/v1/status` now reads
`pricing.state: "ok"`, so question 1 answered itself — the flag cleared. Questions 2
and 3 stand, because the next degraded spell will do the same thing: a visitor was
told the market was thin when the vendor was the problem.**

`GET /v1/status` right now:

```json
{"pricing":{"state":"degraded","reason":"vendor_degraded",
  "since":"2026-09-14T10:21:29.774Z","next_check_at":null,
  "check":{"result":"unverified","at":"2026-09-21T00:10:54Z","seconds":null}}}
```

Six days in `degraded`, `next_check_at: null`, and the only check recorded is
`unverified`. Everything else is healthy: 4/4 workers live, every queue at 0,
all four workers on `dcda4d5`.

**What it did to a visitor.** The owner dropped a 1990s Star Trek: The Next
Generation Thermos lunchbox on the homepage demo. It identified perfectly, then
came back `no_price`, which the demo renders as *"Not enough live listings —
Kevin found the item but too few current listings to stand behind a number."*
**The same kind of item found multiple comps yesterday.** So the demo made a
factual claim about the market that was probably a claim about our vendor.

Three questions, in order of how much they matter:

1. **Is `degraded` real, or is the flag stuck?** If pricing has genuinely been
   impaired since 14 Sep that is the headline; if the state is sticky and
   nothing re-clears it, the flag is worse than useless because it will still
   say `degraded` on the day something actually breaks. `next_check_at: null`
   and `check.result: "unverified"` suggest nothing is re-testing it.
2. **`no_price` should not be returned while the vendor is degraded.** Rule 12b
   is explicit that capacity and vendor problems are not editorial findings: a
   throttled or failing vendor means *we* could not look, not that the market is
   thin. The demo already has a separate `budget_paused` reason that says
   exactly this and blames nobody's photo. Either reuse it, or add a
   `service_degraded` reason to `NotPricedReason` and we will write the copy.
   As it stands the frontend cannot tell the two apart — and per rule 20 it must
   not guess, so this has to come from the payload.
3. **Did the resale fall-through run?** Rule 11 (amended 2026-08-10) says a thin
   retail bucket falls through to `comparable_sale` and the resale median
   becomes the RCV raw, rather than short-circuiting. A vintage collectible
   lunchbox is the exact case that path exists for, so `no_price` on it is
   surprising even with a healthy vendor. If the demo route does not run that
   fall-through, say so — the demo is what a visitor judges the product by, and
   it should not be a worse pricer than the product.

One more, smaller: while `pricing.state` is `degraded`, nothing on the public
site says so. The service banner (rule 6b) is not on the marketing pages, so a
visitor gets a bare "not enough listings" with no context. That is ours to fix
and we will, but it is worth knowing that a degraded flag is currently invisible
to everyone who is not signed in.

---

## 5. A claim-wide audit trail (the Notes & audit tab) — DONE

**Status:** **shipped 2026-09-29** and consumed the same day. `?limit=&offset=`,
newest first, `claim_item_description` on every row so the tab needs no item
list, and `total` (lifetime) distinct from `count` (this page) — we page on
`total`, which the first cut got wrong and would have stopped at the first short
page. A 404 is "not your claim", never an empty history.

**Known scope:** ITEM events only. Claim created / processed / exported / shared
are not in the stream because there is no claim-level event table; folding them
in is a separate piece of work, not a wider query. The tab's heading says "the
lines on this claim" so nobody reads a missing export as an unrecorded one.

The claim's fourth tab has been greyed "Soon" since the port, because the audit
trail is per ITEM: `GET /v1/claim_items/{row_id}/events` exists and works, but
there is no claim-wide read. Assembling one in the browser means a request per
row — 57 on the canonical claim, hundreds on a real one — so we have not.

**`GET /v1/claims/{claim_id}/events?limit=&offset=`** would build it: the same
event shape you already return, across every item on the claim, newest first,
with the item id on each row so the UI can link to the line. Claim-level events
(created, processed, exported, shared, status changed) in the same stream would
make it the whole story rather than just the rows.

That is the one endpoint standing between us and finishing the claim surface —
the tab is designed, and the item drawer already renders this exact shape.

---

## 4. The admin panel needs to ACT on an account — §4.1 + §4.2 SHIPPED; §4.3–§4.5 OPEN

**Status:** new, 2026-09-20. **§4.1 AND §4.2 are both live, and §4.1 is already
consumed (2026-10-05).** `/admin/accounts` and `/admin/accounts/{user_id}` are
real screens reading real accounts.

**We did not know §4.2 had shipped** — we checked `openapi.json`, saw three
admin routes, and wrote a prompt asking for work that already existed. The live
API now serves 95 paths and twelve admin ones. For the record, everything §4.2
asked for is there, nested under the account rather than at `/admin/claims`,
which is the right call since `claim_id` is only unique per owner:

| §4.2 asked for | shipped as |
|---|---|
| their failed jobs | `GET /v1/admin/accounts/{user_id}/jobs/failed` |
| read their claim | `GET /v1/admin/accounts/{user_id}/claims/{claim_id}` |
| their claim items | `GET /v1/admin/accounts/{user_id}/claim_items` |
| audit trail we do not own | `GET /v1/admin/accounts/{user_id}/claims/{claim_id}/events` |

All verified answering 200 against a real account. Filters and paging are in
the spec (`status`, `include_archived`, `room_id`, `unassigned`, `limit`,
`offset`), so there is nothing we need to ask about them — we are building.

**`/v1/admin/revenue` and `/v1/admin/limits` also landed**, which closes
prompt 15 before it was sent; see that entry.

Two notes back:

- **Does `count` mean the whole registry or just this page?** The response is
  `{accounts, count, limit, offset}` with no `total`. We are NOT reading
  `count` as a total, because `/v1/jobs/failed` returns a `count` that means
  this page and the System screen once reported "50 failed jobs" when there
  were 79. Paging falls back to "was the page full?" until you say. If `count`
  is the registry total, say so and we will use it; if you would rather add
  `total`, better still.
- **The plan/billing_state split is real in live data and worth keeping.**
  Three of the five accounts are `plan: "pro", billing_state: "trial"`. We size
  the allowance off `plan`, so those correctly read 2,000/month; had we read
  the state they would have shown a 250 lifetime pool (rule 9b). Flagging only
  because it confirms the rule rather than contradicting it.

**What is actually left is §4.3–§4.5: there is no way to ACT.** Every admin
route is a `GET` (the only non-GET under `/v1/admin` is the demo-preset pair).
So the console can now diagnose completely and repair nothing — the owner can
see that a customer's job died, read their claim, and read who changed what,
then has to go and do something about it by hand.

In the order they matter:

1. **`POST /v1/admin/accounts/{user_id}/credits`** `{items, reason}` — grant
   items after OUR failure burned their quota. This is the one that turns a
   support email into a fix, and quota being append-only (rule 9c) means there
   is no other way to make someone whole.
2. **`POST …/claims/{claim_id}/reprice`** and **`…/unstick`** — re-run pricing
   on someone else's stuck lines, and free a claim wedged in `processing`
   because a worker died. Today only the scheduled reaper can do the second.
3. **`PATCH …/accounts/{user_id}/plan`** — set plan / billing_state, including
   `comped` and `internal`. Note `plan` is still constrained to
   `('trial','pro')`, so this needs a migration; both states must stay excluded
   from the revenue rollup by construction, which `/v1/admin/revenue` already
   appears to do.
4. **`POST …/suspend` / `…/restore`**, then **`…/delete`** (the cascade behind
   "delete my account", currently an email to us).

The two rules at the top of this section still hold: no impersonation, and
every one of these audited and readable back through §4.2.


Three admin screens are live and read real data: System (`/admin/system`),
Platform (`/admin/platform`) and, until it was deleted today, a "support tools"
screen that let an admin compute a depreciation figure. The owner's verdict on
that one, and he is right: *"they don't call Xactimate and ask how much drywall
would depreciate for, they just enter drywall and see what it comes out to. This
admin panel needs to be actually useful."*

So the question is not "what data can we display" but **"what does the owner do
when a customer writes in?"** Today: nothing, because every path stops at
owner-scoped data. Here is the whole list, in the order it matters.

### 4.1 Find the account, see its state

- **`GET /v1/admin/accounts?q=&limit=&offset=`** — search by email or user id.
  Per row: `user_id`, `email`, `plan`, `billing_state`, `included_items`,
  `items_used`, `credit_balance`, `claims_count`, `photos_count`,
  `storage_bytes`, `created_at`, `last_active_at`.
- **`GET /v1/admin/accounts/{user_id}`** — the same, plus that account's claims
  (id, name, status, item/photo counts, totals, created/updated) and its recent
  activity.

Everything below hangs off being able to reach one account.

### 4.2 See what went wrong for THEM

- **`GET /v1/admin/accounts/{user_id}/jobs/failed`** — their dead-letter rows,
  or let the existing `/v1/jobs/failed` take `?actor_id=`. Right now a failure
  carries a bare uuid and no way to reach the customer it belonged to.
- **`GET /v1/admin/claims/{claim_id}`** and **`…/claim_items?claim_id=`** — read
  another account's claim, so "my worksheet looks wrong" can be looked at
  instead of guessed at. Read-only is fine.
- **`GET /v1/admin/claims/{claim_id}/events`** — the audit trail for a claim we
  do not own. This is what answers "who changed that price?".

### 4.3 Fix it

- **`POST /v1/jobs/{job_id}/retry`** and **`POST /v1/jobs/failed/clear`** — from
  prompt 1, still needed: re-run a customer's failed work, and clear rows that
  can never succeed.
- **`POST /v1/admin/claims/{claim_id}/reprice`** — re-run pricing on someone
  else's claim (or their stuck lines), the admin equivalent of Retry deferred.
- **`POST /v1/admin/claims/{claim_id}/unstick`** — for a claim wedged in
  `processing` because a worker died: mark its in-flight rows failed so the
  adjuster can retry. Today only the global reaper can do this, on a schedule.

### 4.4 Change what they are entitled to

- **`POST /v1/admin/accounts/{user_id}/credits`** — grant items after our own
  failure burned their quota. `{ items: 250, reason: "…" }`, audited.
- **`PATCH /v1/admin/accounts/{user_id}/plan`** — set `plan` / `billing_state`,
  including a **comped** state ($0, full features) and an **internal** one for
  staff accounts. Both must be excluded from revenue rollups by construction.
  Note `plan` is currently constrained to `('trial','pro')`, so this needs a
  migration.
- **`POST /v1/admin/accounts/{user_id}/suspend`** / `…/restore` — for abuse or
  non-payment, without deleting anything (rule 15: nothing is ever deleted to
  reclaim space, and the customer's data stays theirs).

### 4.5 Account lifecycle

- **`POST /v1/admin/accounts/{user_id}/delete`** — the cascade behind "Delete my
  account", which is currently an email to us. Server-side, audited, and with
  the same file-reference rules as claim deletion (`kept_shared`).
- **Password reset / resend invite** — if these live in Supabase admin, say so
  and we will point the console at whatever you expose; we will not hold service
  keys in the browser.

### Two rules for all of the above

1. **No impersonation.** The design is explicit: support diagnoses from the back
   office, never by entering the customer's session. Read-only cross-account
   reads plus named actions, never a "sign in as" token.
2. **Every action is audited** — who, what, when, why — and readable back
   through 4.2. An admin action that leaves no trace is worse than no action.

### What we would build first

Given 4.1 and 4.2 alone, the console gets: an account search, an account page
showing plan, usage, storage, claims and failures, and a route from a failed job
to the customer it hurt. That is the minimum for the owner to answer a support
email. 4.3 turns it from diagnosis into repair.

If any of this already exists under a different path, tell us the shape and we
will build against it.

---

## 3. Make the depreciation schedule and comp routing editable — DECLINED

**Status:** sent 2026-09-28. **The contract question is answered: a schedule
edit cannot rewrite priced lines.** Depreciation amount, pct, method and rule
version are stored on each item at pricing time, so a claim exported last week
reopens exactly as it was — rule 22 holds by construction, and no re-price is
implied by an edit.

**DECLINED 2026-09-29.** Kevin stays on the XactContents schedule, and
depreciation is edited PER LINE inside a worksheet — `dep_manual` (0–1) on the
override/edit path already locks a line's depreciation, and that path works. No
schedule write routes are coming, so the Platform screen is final as a
read-only surface: it answers "why did that line depreciate like that?", which
is what it is for.

The admin console's Platform screen (`/admin/platform`) reads
`GET /v1/depreciation-rules` and `GET /v1/sources` and renders both: 87 schedule
lines (class, useful life, mode, ceiling, PCS code, appraisal-only) and the comp
routing per category. It is read-only because there is no write route, which
makes it a diagnostic screen rather than a control.

The owner wants to change these without a deploy. What we need:

1. **`PATCH /v1/admin/schedule/{line_key}`** — edit one schedule line:
   `useful_life_years`, `mode`, `flat_pct`, `max_pct`, `appraisal`. The key is
   the one you already return (`"Jewelry & Watches > All Other Jewelry"`).
2. **`PATCH /v1/admin/sources/routing/{category}`** — reorder or replace the
   source list for a category.

Three things we'd want in the contract, because money depends on them:

- **What happens to existing lines.** Our assumption: a schedule edit changes
  what FUTURE recalculations produce, and never silently rewrites items already
  priced — a claim exported last week must still open as it was (rule 22).
  Confirm, and say whether a re-price is needed to pick up a new life.
- **An audit trail.** Who changed which line, from what to what, when. This is
  the number a carrier argument turns on; an unlogged edit is worse than no edit.
- **Validation you enforce.** Life of 0 vs null (null = never auto-depreciates),
  `max_pct` bounds, and whether `appraisal: true` may be cleared at all for the
  four special-limits classes (Jewelry, Fine Arts, Firearms, Furs).

The frontend already renders every field; wiring an editor on top is small once
the routes exist.

---

## 2. Admin console: account and revenue data — SUPERSEDED by prompt 4

Kept for the revenue question, which prompt 4 does not cover:

For **Revenue (67)**, tell us what is knowable rather than us guessing: if Stripe
is the source of truth for MRR, does anything in our database mirror
subscriptions, or should that screen stay empty until it does? A real zero is
fine; a plausible chart is not. Comped and internal accounts carry `mrr: 0` and
must be excluded from every rollup by construction, not by a filter someone
remembers to apply. No per-seat language anywhere — pricing is flat monthly
(rule 9).

---

## 1. Failed jobs: an admin can see them and do nothing — DONE

**Status:** **shipped 2026-09-29.** `POST /v1/jobs/{id}/retry` (409 rather than
a second enqueue for a job that is not dead-lettered) and
`POST /v1/jobs/failed/clear` (admin only, must name `job_ids` or
`all_failed: true`). Both wired into the System screen, per cause group, with a
confirm on Clear because it destroys the traceback.

**Two corrections to what that screen was telling us**, both ours to own: the
"50 rows" was the server's DEFAULT `limit=50` read as a total — the real number
was 79 — and it now asks for 500 and prints "N+" if it ever fills. And 77 of
those were not a fixed bug but a live race (deleting a claim while its photos
were still extracting dead-lettered every queued job), since fixed. The queue
reads 0.

The original diagnosis follows, kept because it is how the count stopped meaning
"needs attention".

`/admin/system` now surfaces `GET /v1/jobs/failed`, grouped by cause. Today's
queue is 50 rows in 2 causes:

- **48 × `RuntimeError: staging_photos row N not found`** from
  `extract_staging_photo_task`, rows 88–135, 9 Jun – 5 Aug, one account
  (`5f8bfb1f-7125-45bf-9767-91997fd256b0`).
- **2 × `TypeError: process_claim_item_task() takes 1 positional argument but 4
  were given`**, 2 Jun, no actor.

Both look like bugs since fixed, leaving dead-letter rows behind. Please confirm,
and clear them if so — the count on that screen should mean "needs attention",
not "history".

---

## 41 · `override_reason` on the claim-items LIST payload

**Measured on prod 2026-12-04.** `GET /v1/claim_items/{id}` (detail) returns
`override_reason: "Price from imported list"` on a line created by
`…/items/bulk` with a file price. `GET /v1/claim_items?claim_id=…` (the list
the worksheet grid renders from) **does not include the field at all**.

Consequence on screen: the worksheet's Source column shows a receipt line as
**"Receipt"** — it can, because `valuation_basis` IS on the list row — but an
imported, file-priced line falls through to the dashed **"+ add"** chip, which
reads as *no source, go find one*. On the owner's Hansen claim that is eight
custom-furniture lines totalling $42,300 whose prices came from a named
preparer's replacement-value statement, displayed as though nobody knows where
the figures came from.

The provenance already exists and is already written. It is one field short of
being visible.

**Ask:** include `override_reason` in the claim-items list serialiser, same
value as the detail route. No new computation, no new column.

Once it lands the frontend will add a Source-column case beside the existing
receipt one — naming the origin instead of offering "+ add" — exactly as
`valuation_basis === 'receipt'` already does.

**Related, separate, worth a decision rather than a patch:** a photographed
inventory posted to `…/items/parse` is transcribed and discarded. Verified:
Hansen's photo count was 2,250 before and after the furniture import, and each
of the eight lines has `photos: []`. So the document that substantiates
$42,300 is on nobody's claim. Options, in rough order of cost: (a) leave it,
and tell adjusters to upload the page through Add photos separately; (b) keep
the parsed pages as claim photos, unattached; (c) attach the page to the lines
it produced — but rule 1 says a photo backs at most ONE item, so one statement
page cannot back eight lines, and this would need a claim-level documents
concept rather than a photo. (a) and (b) are small; (c) is a product decision.

---

## 42 — An import batch id on the row, so an import can be taken back tomorrow

**Why now.** A 697-row inventory imported on 2026-12-04 with its Source-link
column mapped and not one link landed — the file was a Google Sheet downloaded
as CSV, and a CSV cannot carry a hyperlink, so the addresses never left the
spreadsheet. The import itself was correct. Undoing it was not possible in the
product: the worksheet's bulk Delete takes ticked rows, 697 of 2,475 cannot be
ticked, and there is no filter that says "the rows that arrived together". It
was undone by calling `DELETE /v1/claim_items` directly against prod.

The frontend has since kept `item_ids` from the create and put **Undo this
import** on the result step, which covers the next sixty seconds. It cannot
cover the case that actually matters — the adjuster who opens the worksheet,
scrolls, sees the column is empty and comes back. Those ids are gone with the
page.

**The ask.** An `import_batch_id` (uuid) stamped on every row created by one
`POST /v1/claims/{id}/items/bulk` call, returned in the 202 beside `item_ids`,
exposed on the list payload, and filterable:
`GET /v1/claim_items?claim_id=…&import_batch_id=…`.

That is enough for the worksheet to offer the same batch filter the photo path
already has (rule 22d) and for Delete to act on a whole import. Chunking means
one file is several calls, so either accept a client-supplied batch id on the
request, or return one per call and let the client hold the set — whichever is
cheaper; the client knows which calls belong to one file.

**Not asked for:** soft delete, an undo endpoint, or a compliance trail. Rule 15
settles that — hard delete is the product decision, and `DELETE
/v1/claim_items` already does the work. This is only about being able to NAME
the rows.

**Related, already fixed client-side:** the preview now reports a mapped
Source-link column that holds no URLs, so this particular file cannot waste an
import again. Worth knowing on your side too: `parse_xlsx` reads
`cell.hyperlink.target` and recovers these links properly — it is the CSV path
that cannot, and that is the file format adjusters reach for first.

---

## 43 — Receipt-derived lines that carry no purchase date, and an override route that falls over under load

Two findings from a live 2,412-line total loss (`hansen-contents`), 2026-12-06.

### 43a. 1,663 lines in a receipts room with no `receipt_imported` event

The claim holds 1,671 lines whose `room_area` is "Receipts", priced by the
engine (`retail` / `like_kind_new` / `comparable_sale`), each with a receipt
image attached. **1,663 of them have `age_years: null`.**

Sampled 40 of them across the whole set: **not one** has a `receipt_imported`
event. No purchase date, no store, no `batch_id`. Their only events are
`priced` + `completed`, and their images are hash-named jpegs. The 47 lines
on the same claim with `valuation_basis: "receipt"` all DO have the event,
with store and date present (`NFL Shop` / `2026-09-05`, `Fanatics` /
`2025-11-18`), and their ages were set correctly from it — so
`receipt_tasks.py` works where it runs.

So either those 1,663 did not come through the receipt importer at all, or
the event insert failed for every one of them. **Both are worth knowing, and
the second is invisible by construction** — the insert is wrapped in
`try/except` that only `logger.warning`s, so a line can be created, priced
and photographed with its entire provenance silently absent. The contract's
own sentence for order-total receipts says "the purchase date still sets
`age_years`"; on this claim it did not, for 1,663 lines.

**Consequences, in money.** `age_years: null` means 0% depreciation. Those
lines carry **$81,898.66** RCV incl. tax against **$80,983.74** ACV — 1.1%
depreciated, on a claim that otherwise depreciates 24.96%. That is roughly a
quarter of the claim's replacement cost sitting at full value, which is the
first thing a carrier would challenge.

**Asks.** (1) Is the purchase date recoverable server-side for these lines —
is it still in the `receipts` batch records even though it never reached
`claim_item_events`? If so an owner-side backfill is far better than anything
a client can do. (2) When the `receipt_imported` insert fails, surface it:
either fail the line's creation or carry a flag on the row, because a
warning in a log is not a channel the product can read. (3) Confirm which
path actually created these, if the batch records can say.

### 43b. `PATCH /claim_items/{row_id}/override` 502s under modest concurrency

Setting `age_years` on 1,645 lines, each call routing through the engine:

- **6 concurrent** — clean, ~2.2 writes/sec.
- **20 concurrent** — **234 failures**, all `502` with
  `{"detail":"Update failed: Server disconnected"}` or
  `{"detail":"Update failed: [Errno 32] Broken pipe"}`.

The route has no rate limiter (no `limiter.limit` on it in `main.py`), so
there is nothing telling a client to slow down — it just drops connections,
and a `502` from a write is ambiguous about whether the write landed. Either
a limit with a `Retry-After`, or a documented safe concurrency, would let a
client behave. A **bulk age endpoint** would be better still: this is the
one field an adjuster sets across a whole claim, and 1,645 single-row engine
recomputes is the wrong shape for it. `PATCH /v1/claim_items/age` taking
`[{item_id, age_years}]` capped at 500, mirroring the bulk delete, would
replace the whole thing with four calls.

*Client-side for now: 6 concurrent, and reconcile against a re-read rather
than trusting the response, since a 502 here does not mean the row is
unchanged.*

---

## 48 — There is no way to delete a claim photo once its batch has been processed, and unpriced photos pile up

**DONE — live on prod 2026-12-11 (`89d8a83`).** `DELETE /v1/claims/{id}/photos` takes `{photo_ids}` (1–5,000) and answers `{deleted, skipped, refused}`; `refused` is the closed set `backs_line_item` — the photo is on a line item **or is a row's `primary_photo_id`**, refused whatever the client sends — and `clustering`. `skipped` (already gone, not on this claim) is not an error, so a retry after a timeout is safe. Single: `DELETE …/photos/{photo_id}`, `409` for either refusal. Contract in `kevin-backend/FRONTEND.md`. **Frontend wired the same day:** the Photos tab's selection-bar delete and the detail panel's now use these, and the “current staging batch only” gate is gone.

**Owner, 2026-12-11:** “if I select all images that didn't price, for whatever
reason, why can't I delete them to clean up my photos section?” On
`hansen-contents` that is **427 photos** backing no line item.

He cannot, and after building the bulk control I can say exactly why: **the API
has no endpoint for it.** The only two photo deletes are

- `DELETE /claim_items/{row_id}/photos` — detaches from a row, keeps the photo
- `DELETE /claims/{claim_id}/staging/photos/{photo_id}` — deletes a STAGED photo

Once a staging session reaches `processed`, its photos are reachable by
neither. The frontend now offers **Delete N photos** on the Photos tab
(da27de1), correctly scoped to the current unprocessed session — and on this
claim it is hidden for all 427, because every one of them is past that point.
The control is right; there is simply nothing behind it for these.

### This is NOT the rule 22 case, and `delete_staging_photo`'s own docstring says so

> **This is not the “excluded, never deleted” rule.** That rule governs
> PROCESSED evidence: once a photo has been clustered, confirmed and
> **promoted onto a line item** it is part of the claim record…

The line is drawn at **promotion**, not at processing. These 427 were never
promoted — `item_id` is null. They are context shots, duplicates, blurry
frames and barcode close-ups of something already counted: by rule 1 most
photos on a claim never become items. Nothing on the worksheet cites them, and
no export references them. Keeping them is not defensibility, it is clutter
the adjuster is asking to clear, and rule 15 says it is the customer's data.

### Ask

`DELETE /v1/claims/{id}/photos/{photo_id}`, refusing with 409 when the photo
backs a line item (`item_id` not null) — that refusal IS rule 22, enforced
server-side where it belongs rather than inferred by the client from session
status.

Bulk selector alongside it, same shape as ask 46 so all three land together:
`{photo_ids: [...]}`, skip what is already gone, return `{deleted, skipped,
refused}` with `refused` naming the ones that back lines.

Storage matters here too: at 4.2 MB a capture (`STORAGE_AVG_PHOTO_MB`) those
427 are about **1.8 GB** on one claim, against Pro's 500 GB pool. An adjuster
who cannot delete anything pays for every context shot forever.

### Interim

`INTERACTIONS.md` row 665 has long listed `DELETE /v1/claims/:id/photos/:photoId`
as planned (🔌). This is that row, with a measured reason and the rule-22
boundary drawn where the backend already draws it.

## 47 — FOR REVIEW: the API stalls completely for 60–90s, and the shape of it points at the shared HTTP/2 DB connection

**Owner, 2026-12-11: “send over to the backend for review.”** This is a
diagnosis to check, not a change to make. Three episodes on 2026-12-10–11, each
the same: the service accepts connections and answers nothing — including
`/v1/status` and `/healthz`, which take no token — then recovers on its own.
Measured from outside during one: **2 of 6 requests timed out at 25s, one took
20s, three took under 0.3s.** It stalled a claims dashboard, an exports list,
and twice wedged a run of 695 writes.

### The chain, as the code reads

1. **One process.** `railway.toml` starts `uvicorn main:app` with no
   `--workers`.
2. **Almost nothing is async.** 105 of 113 routed handlers are sync `def`, so
   they run in anyio's thread pool — **40 threads**, never resized. That is the
   entire concurrency budget of the API.
3. **All 40 share one DB client.** `database.py` builds a single module-level
   Supabase client at import; `requirements.txt` pins `httpx[http2]`, so DB
   traffic multiplexes over a shared HTTP/2 connection.
4. **That client has no timeout.** `DEFAULT_POSTGREST_CLIENT_TIMEOUT` is **120
   seconds** and nothing overrides it.

Wedge the shared connection and threads pile up behind it at 120s apiece; the
pool drains; every endpoint stalls, authenticated or not, because the pool is
shared. It clears when the streams finally die. That is the observed shape.

### Why the HTTP/2 connection specifically

From `/v1/admin/errors`, on a live claim:

```
12-09 19:20  /v1/claims/68-sweetgum-ln/staging
httpx.LocalProtocolError: Invalid input ConnectionInputs.RECV_HEADERS
                          in state ConnectionState.CLOSED
```

That is the h2 state machine refusing a response on a connection it already
considers closed — one HTTP/2 connection used from many threads. Not new
either: `services/http_retry.py` documents the same family (GOAWAY /
`RemoteProtocolError`) costing “5-7% of photo downloads under parallel load”.

**And that retry layer does not cover this error.** `_DROPPED` is
`RemoteProtocolError`, `ReadError`, `WriteError`, `ConnectError`,
`ConnectTimeout`. `LocalProtocolError` is absent, so it is not retried even on
a GET, where a resend is safe by that module's own reasoning.

### What was ruled out, by measurement

- **Not raw concurrency.** 12 simultaneous `/v1/status` calls: worst 0.27s, no
  `pre` span at all, i.e. zero thread-pool queuing.
- **Not missing indexes.** `claim_items_claim_id_idx`, `staging_photos_session_idx`
  and the rest are present. (An earlier claim of mine that they were missing was
  a bad grep; it is wrong, ignore it.)
- **Not export alone, but export is a real second problem.** `GET
  /claims/{id}/export` is a sync handler that builds the file **in-process**.
  Measured with `Server-Timing` on two claims (22 items, 388 items), separating
  `db` from `app`: PDF CPU is **~2.3 ms/item**, so a 2,785-item claim is about
  **7.5 seconds of GIL-held pure-Python CPU** in the only process the API has.
  Every other request waits behind it. Too small to explain 90s, too large to
  leave in the request path.

### Not proven

No stall was caught live with instrumentation. A timeout is not an unhandled
exception, so the three episodes left nothing in the error log; the h2 error
above is from 12-09. The link from that error to those stalls is **inference**
— consistent with every symptom, not directly observed. Worth confirming before
anyone rewrites much.

### Suggested order, cheapest first

1. **An explicit timeout on the Supabase client** (10-15s). One wedged call
   costs a thread 120s today. Smallest change, biggest cut in blast radius.
2. **HTTP/1.1 for the DB client**, or a client per thread. Removes the shared
   state machine behind both this error and the documented GOAWAY incident.
3. **Add `LocalProtocolError`** to the retryable set for idempotent requests.
4. **More than one uvicorn worker.** One process means one bad connection is a
   total outage rather than partial degradation.
5. **Move PDF/xlsx generation to the worker**, which already exists.

`CAPACITY-PLAN.md` covers the worker pipeline and the SerpApi quota thoroughly
and says nothing about the web tier — and notes that no concurrent-user run has
ever been performed. This is the gap it did not cover.

## 46 — Staging has no bulk photo delete, and one photo per request does not scale

**DONE — live on prod 2026-12-11 (`89d8a83`).** `DELETE /v1/claims/{id}/staging/photos` takes exactly one of `{photo_ids}` (1–5,000) or `{group_keys}` (1–2,000) and answers in the same `{deleted, skipped, refused}` shape; active session only (other sessions' ids are `skipped`), `409` for the whole call while clustering runs, emptied sets pruned, safe to retry. The bulk reclassify came with it: `PATCH /v1/claims/{id}/staging/groups` `{group_keys, kind}` → `{changed, skipped}`, keys only, so refetch `GET …/staging` afterwards. **Not wired yet** — page 73 still deletes and excludes one photo at a time through `runBulkWaves`, which works; moving it is a change to a flow that took two rounds of hardening and wants its own pass.

**Owner, 2026-12-10, from a live session.** Clearing a 470-set staging batch
(512 photos) means 512 calls to
`DELETE /v1/claims/{id}/staging/photos/{photo_id}`. The client runs six at a
time — the house limit, since 20 concurrent writes earned several hundred
`502 Server disconnected` on 2026-12-06 — so that is ~85 sequential waves and
one to two minutes of a modal the adjuster must not close.

It also made a service wobble expensive. While the API was accepting
connections without answering them earlier that day, one timeout killed the
whole run, the dialog closed, and the grid still listed every photo. The
adjuster pressed Delete again, the second run re-sent ids that were already
gone, took a `404` on its first wave and stopped too. Ten sets a click, for as
long as anyone was willing to keep clicking.

**The frontend half is fixed and shipped** — `404` counts as success,
transient statuses retry, a real refusal still stops, both outcomes refetch,
and the modal now carries a determinate bar with the per-photo cost stated.
That makes it correct. It does not make it fast.

### Ask

`DELETE /v1/claims/{id}/staging/photos` taking `{photo_ids: [...]}`, shaped
like the two bulk endpoints that already exist:

- `PATCH /v1/claim_items/assign-room` takes 1–20,000 ids all-or-nothing
- `DELETE /v1/claim_items` takes `item_ids` 1–500 and skips unowned ids

Prefer the second's tolerance: **skip ids that are already gone or not in this
session rather than failing the call**, and return `{deleted, skipped}`. A
delete whose goal state is "these photos are not here" should be idempotent —
that property alone would have prevented the loop above.

`group_keys: [...]` as an alternative selector would be better still, since
the UI always deletes whole sets, and the client currently expands sets to
member ids only because the API counts in photos.

### And the same for reclassify — this one is worse

**Owner, 2026-12-10: “we need to allow bulk delete, bulk merge etc.”** Taking
the staging bulk actions in turn:

| Action | Today | |
|---|---|---|
| **Merge** | `POST /staging/groups/merge` takes `group_keys` | already bulk, nothing needed |
| **Delete** | one `DELETE` per photo | ask above |
| **Exclude** | one `PATCH /staging/groups/{key}` per set | **ask below** |
| Set note | one `PATCH .../note` per set | per-set by nature, fine |

Exclude was the sharper bug. The selection bar fired `reclassifyGroup` from a
bare `for` loop with no await and no throttle, so excluding 274 sets opened
**274 simultaneous** `PATCH`es — against a service that returned several
hundred `502 Server disconnected` at a concurrency of 20, and whose rate limit
is 120 requests a minute, cleared in about three seconds. Each response also
re-applied the whole session from a different moment, last one landing wins.
Now throttled to six with the delete's retry rules; it wants the same endpoint
treatment:

`PATCH /v1/claims/{id}/staging/groups` taking `{group_keys: [...], kind}`.

Both asks are the same shape and could ship together: a selector, a tolerant
server-side loop, and a `{changed, skipped}` count back.

### Not in scope

Staging deletes are pre-processing and are NOT the "excluded, never deleted"
rule (rule 22) — `delete_staging_photo`'s own docstring makes that distinction
correctly. Nothing here asks to delete promoted evidence.

## 45 — Gmail rejects the contents PDF as a virus, and the cause is the Source Links

**Owner, 2026-12-08:** a 1.5 MB contents PDF for `hansen-contents` could not be
attached in Gmail — red **"Virus detected!"** on upload. It has happened on
every attempt since. The adjuster's main way of delivering the document is
blocked.

### The file is clean. I checked before blaming anything.

`Hansen Contents - Incomplete.pdf`, 1,575,594 bytes, ReportLab, `%PDF-1.4`:

- **no** `/JavaScript`, `/JS`, `/Launch`, `/OpenAction`, `/AA`, `/EmbeddedFile`,
  `/RichMedia`, `/XFA`, `/SubmitForm`, `/Encrypt` — zero active content
- no images at all (0 `/DCTDecode`, 0 `/JPXDecode`), 136 Flate streams
- structurally intact: 2,933 objects against a trailer declaring `/Size 2934`,
  one `startxref`, clean `%%EOF`

What it does carry is **2,657 `/URI` link annotations across 1,030 distinct
domains** — one Source Link per priced line — of which **816 domains appear
exactly once**. That is the long tail of Google Shopping merchants.

### It is domain reputation, not link volume. Measured, not guessed.

Four variants, each **byte-for-byte identical to the original except for the
link targets** (URLs overwritten with filler of the same byte length, so the
xref table stays valid and nothing else can account for a difference). The
owner attached each to Gmail:

| Variant | Links | Domains | Gmail |
|---|---|---|---|
| A | 0 | — | **accepted** |
| B | 2,648 | all but 9 junk-TLD links (`.top`, `.online`, `.live`, `.shop`, `.store`, `.asia`, `.site`) | **rejected** |
| C | 1,199 | ~32 household names only (Walmart, eBay, Target, Amazon, Home Depot…) | **accepted** |
| E | 1,199 | every domain, evenly spread through the document | **rejected** |

C and E hold the link **count identical at 1,199** and vary only the domain
mix. C passes, E fails. So:

- it is **not** the number of links — 1,199 is fine with clean domains;
- it is **not** the obvious junk TLDs — removing all nine changed nothing;
- it is **at least one specific domain in the long tail**.

### We cannot screen for it, and that is the important part

I cross-referenced all 1,022 hosts against **211,416** known-bad hosts from
phishing.army, StevenBlack and OpenPhish: **zero hits**. Whatever Gmail objects
to lives in Google's own Safe Browsing / reputation data, which we cannot query
without a Safe Browsing API key and cannot mirror. **A blocklist-based fix
would therefore be a fix we can never verify**, and the next unlucky merchant
puts us straight back here.

### The TLD allowlist already in flight is a GOOD change — but it is not this fix

The owner has separately asked for comps to be restricted to `.com`, `.org`,
`.net`, `.co` and `.us`, because he does not want lines **priced** off weird
domains. That is his call and a sound one on its own merits: a carrier
clicking a Source Link and landing on `shinymarch.online` undermines the
document whatever Gmail thinks. Ship it.

It will not, however, unblock Gmail, and nobody should expect it to:

- On this document the rule removes **15 links across 5 domains** —
  `ravir.de`, `shop.strayer.edu`, `superarbor.io`,
  `www.gerrielightingstudio.ca`. A German retailer, a university store and a
  Canadian lighting shop.
- Variant E was drawn from a copy with every junk TLD (`.top`, `.online`,
  `.live`, `.shop`, `.store`, `.site`, `.asia`) **already removed**, leaving
  only `com/net/co/org/us/de/ca/edu/io`. Gmail rejected it anyway.
- **980 of the 1,023 domains are `.com`.** The offender is overwhelmingly
  likely to be one of them, and no TLD rule reaches a `.com`.

One caution worth raising with the owner before it ships: this filters which
comps the ENGINE may use, not merely which links get printed, so it moves
prices — and rule 10 has the engine deliberately spanning specialty stores,
brand-direct storefronts and marketplaces. `.ca`, `.de`, `.io` and `.shop`
include real brand-direct sellers. A reputation or merchant-quality signal
would cut closer than the TLD string, if one is available.

### Ask: route every PDF Source Link through one Kevin address

In the PDF only, write the annotation as `https://www.kevin.co/s/<token>` and
302 to the stored comp URL. The document then carries **one** domain — ours,
with our reputation — instead of a thousand we do not control. This is the only
option that survives a domain Google dislikes for reasons invisible to us.

Four things it must get right:

1. **Token → URL lookup server-side. Never `?url=` passthrough.** An open
   redirect turns kevin.co into a phishing relay and gets *our* domain listed,
   which is the one failure worse than the one we are fixing.
2. **Tokens outlive the export file.** The PDF is a legal artifact that lives
   in the adjuster's and carrier's hands long after the 7-day export expiry. A
   token that dies with the job turns every old document's links into 404s,
   which is worse than a stale retailer link (a stale link is fine — the
   adjuster re-researches; a dead kevin.co link looks like we broke it).
3. **PDF only.** The `.xlsx` keeps raw comp URLs: XactContents parses that
   file, and a redirect in a cell a machine reads is a liability, not a help.
4. **It changes nothing about provenance (rule 10).** One hop, same
   destination, `manual_source_url` untouched on hand-priced lines.

### Second, smaller ask, worth doing on its own merits

A PDF option to render Source Link as **plain text** (merchant name, no
annotation). Variant A proves it sails through any scanner, and it is the
natural fallback for anyone emailing into a stricter gateway than Gmail.

### Not asked for, but noticed

The comp engine is citing domains like `shinymarch.online`, `rcdrone.top`,
`bookpop.shop` and `talkshop.live` as the provenance for a carrier-facing
price. Gmail aside, a carrier clicking a Source Link and landing on a no-name
dropshipper undermines the document. Worth a conversation separately from this
bug.

### Shipped on the frontend meanwhile (8a84240)

An inventory-only PDF streams straight to the browser and creates no export
job, so the one format most likely to be emailed was also the only one with no
share link to send instead of an attachment. There is now a **Create share
link** button after a direct download, which starts the equivalent job on
demand. That is the owner's working delivery path until this lands — it is a
workaround, not the fix.

## 44 — Compact line numbers, but only before the first export

**Owner, 2026-12-06, looking at the worksheet:** the `#` column jumps
**1823 → 2521**, and "there is a jump in numbers and that should never
happen."

### Why it happens, and why it is not a defect

The gap is ask 29 / migration 0062 working as designed. `claims.next_line_no`
plus an insert trigger assign `line_no` at creation; it is never reused and
never renumbered, and the export reads the same column. That replaced
POSITION-based numbering, under which deleting one row shifted every row
beneath it and a schedule already sent to a carrier began citing different
items. On `hansen-contents` the gap is exactly the 697-row import that was
reverted (#1824–#2520), plus 108 more from other deletions: 3,217 highest
number against 2,412 rows, 805 retired.

So the owner's rule and rule 22b collide head on. Once a row is deleted you
can have contiguous numbers or immutable numbers, not both. **One of them has
to give, and which one depends on a fact neither rule mentions.**

### The resolution: numbers are only sacred once they have left the building

Rule 22b's own justification is "because an export already sent to a carrier
cites those numbers." That is a CONDITION, not a constant. **`hansen-contents`
has `exported_at: null`** — nothing has ever gone out, so those 697 numbers
have never appeared on any document, and nothing anywhere refers to them.
Keeping the hole costs the adjuster a worksheet that looks broken and buys
precisely nothing.

### The ask

`POST /v1/claims/{claim_id}/renumber` — reassign `line_no` 1..N in current
order and reset `next_line_no`.

- **`409` once the claim has ever been exported** (`exported_at IS NOT NULL`,
  or any export job on record — whichever is the firmer signal your side).
  After the first export the gap is load-bearing and must stay.
- Returns `{ renumbered, highest }` so the UI can say what happened.
- Should the client call it automatically after a bulk delete on an unexported
  claim, or only from an explicit control? Owner's call, but automatic is
  probably right: nobody wants to think about this, and before an export there
  is no reason to.

**Frontend cannot do any part of this.** `line_no` is response-only — there is
no write path, and `numberRows` in `src/lib/rows.ts` deliberately refuses to
invent one (a client-side index is exactly the bug 0062 removed, and on a
claim with mixed numbering it could repeat a number on an exported schedule).

### The other half, for claims that HAVE been exported

There the hole stays, and the worksheet should say so rather than let it read
as missing inventory: a thin marker between #1823 and #2521 along the lines of
*"697 numbers retired — lines deleted after export v1"*. That is a frontend
job and is not blocked on this ask; flagged here so the two halves are
designed together rather than one being built twice.
