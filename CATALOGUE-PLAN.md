# CATALOGUE-PLAN.md — an internal retail-item database

Brief for a dedicated session. Raised by the owner 2026-12-29:

> "what we can do to start scraping all sites that allow it and creating an
> internal database of all retail items that we can build and have descriptions
> search that at first and then if that doesn't work run our normal pricing
> engine. We would still use their credits per line item but would increase
> stability and decrease costs on our end."

The goal is right and the business case is sound. Three things change the shape
of it, and the first is legal.

---

---

## 0. Read this first — what is already known

⚠️ **`COMPETITOR-ICONTENTSPRO.md` section 7 ("How the economics work", audited
27 October 2026) covers much of this ground already.** Read it before doing any
competitive research for this project. A research pass run without it in hand
produced two false "new findings" on 2026-12-29 — a quote reported as removed
from their site that was live and verbatim all along, and a pricing table
reported as "restructured" whose every figure was already in that file. Both
errors came from having no baseline to diff against.

What that audit established, which bears directly on the plan below:

- Their scale: **50+ Google Play installs, 2 App Store ratings**, developer
  Hogan LLC / "Hogan3, LLC". No published terms of service and no privacy
  policy — every legal URL 404s.
- Their per-claim pricing is therefore **a hypothesis, not a tested price**. A
  tier advertising 100 claims a month has not met 100 claims a month.
- App Store 1.2.4 (Aug 2025) added "an Enterprise Plan with higher usage
  limits", so per-item ceilings exist but are absent from the pricing page.
- The audit's own conclusion on method: *"a cached catalogue would explain the
  gap better than anything else visible"* — inferred from economics, never
  confirmed.

**That last inference now looks wrong, and the correction is the reason this
plan matters.** Their support page tells users *"If only some vendors fail, the
vendor site may be rate-limited — try again in 10 minutes."* That is live
per-item vendor retrieval hitting throttling — our architecture and our exact
failure mode, not a catalogue lookup. So the likeliest picture is live
retrieval that does not scale, unexposed so far because the volume to expose it
does not exist.

**Which means no competitor appears to hold a caching or catalogue layer.**
This is not parity work. It is the one place where a flat per-claim price is
structurally unable to follow.

---

## 1. "Sites that allow it" is a nearly empty set

Among major retailers this is close to zero. Scraping product catalogues is
prohibited by the terms of service of effectively every store whose prices an
adjuster cares about — and `robots.txt` on most product paths disallows
non-search-engine agents. Assume no major retailer permits it until their
terms are read and say otherwise in writing.

**But the goal does not need scraping.** Official product APIs and affiliate
feeds give the same data, licensed, with a stable schema and no exposure:

| Source | What it gives | Catch |
|---|---|---|
| **Best Buy Developer API** | real product + price data, free tier | electronics/appliances only |
| **Amazon Product Advertising API** | huge catalogue, authoritative | needs an affiliate account with qualifying sales; strict call limits |
| **Walmart affiliate / IO API** | broad general merchandise | approval required |
| **eBay Browse API** | active listings; Marketplace Insights gives SOLD data | ⚠️ sold data is barred from estate provenance by domain rule 8b — active only |
| **Target, Home Depot, Lowe's** | partner programs exist | gated, case by case |

Open question for the session: which of these clear legal review, and what each
costs. That is the gating work, not the engineering.

⚠️ Note the eBay trap specifically. Rule 8b forbids labelling an estate source
as "sold" — V1 FMV is a haircut off retail from ACTIVE listings. A sold-comp
endpoint is exactly the thing that must not leak into estate valuations, and a
catalogue that quietly mixes them would breach it invisibly.

---

## 2. A speculative catalogue pays for SKUs nobody prices

This is the real architectural argument, and it points somewhere slightly
different from where the idea starts.

Acquiring "all retail items" means paying to ingest millions of SKUs, then
paying again to keep them current — retail prices move weekly, so a static
catalogue is a decaying asset. That is the same vendor-call cost problem moved
upstream, and made larger.

**The demand-driven version is strictly cheaper and is already filed as
BACKEND-PROMPTS 53.** Cache every comp the engine fetches, keyed by normalised
make + model, and the database accretes from real usage: we pay once per SKU we
actually price, never for one we don't, and the cache concentrates itself on
exactly what adjusters really inventory — which nobody can predict from the
outside, but the corpus already knows.

Ask 53's step zero is the measurement that decides how big this prize is:
**what fraction of priced items share a normalised make + model?** At a 10%
repeat rate none of this is worth building. At 50% it is transformative. That
number should land before anyone commits to a catalogue strategy.

Modelled on CAT ($999 / 9,000 items), the margin effect of hit rate alone:

| Cache hit rate | COGS | Margin |
|---|---:|---:|
| 0% (today) | $720 | 27.9% |
| 20% | $576 | 42.3% |
| 40% | $432 | **56.8%** |
| 60% | $288 | 71.2% |

So the sequence is: **measure, then cache on demand, then seed selectively**
from an official API for the few categories where repeat rate is highest and a
feed is legally available. Not: acquire everything, then find out what was used.

---

## 3. Description-first search is a different, harder problem

"Have descriptions search that first" is not a cache lookup — it is retrieval
over text. Two distinct cases, and only one is easy:

- **Has a model number.** Normalised `mfr` + `model` is a near-exact key. This
  is the easy, high-confidence path and most of the value.
- **Description only.** "brown leather recliner" must match a catalogue entry
  by meaning, which needs embeddings or a search index, and carries a real risk
  of confidently matching the WRONG product. A wrong price with a plausible
  source link is worse than no price, because it is defensible-looking on a
  carrier-facing document.

Any description-only match needs a similarity floor below which it falls
through to the live engine rather than guessing. Rule 20 also applies: the
frontend stays dumb about valuation, so all of this is backend-side.

---

## 4. What stays true regardless

- **Provenance survives or this is worthless.** Rule 10: the Source Link points
  at the listing the price came from. A catalogue entry must store the listing
  URL, not just a number, and a cached price with a dead link is worse than a
  fresh search. `comp_sample_size` carries through unchanged; `null` stays
  `null`.
- **Staleness is already sanctioned.** Rule 10 deliberately says "a listing",
  never "a live listing", because links go stale and the claim is about what
  the price *is*. That is what makes caching legitimate at all.
- **The vendor and the method stay internal** (rules 10 and the 2026-10-04
  amendment). A catalogue does not change what we publish: provenance is the
  link, and the recipe is never stated on a customer-facing surface.
- **Hand-priced lines are never cached** — they have no comps and carry the
  adjuster's own `manual_source_url`.

---

## 5. The billing question this raises

The owner's note says *"we would still use their credits per line item"*, which
reads as: **a catalogue or cache hit still charges the allowance.** That is
almost certainly right and it is what ask 53 assumes — but it is the open
question flagged there, and it needs the owner to say so **in the backend
session**, not relayed from here.

The tension is worth stating plainly, because it is the same one that made
file-priced imports free. Rule 9c charges the allowance when Kevin prices an
item, justified because "the API spend is already incurred" — and on a cache
hit it is not. The distinction that resolves it: on a file-priced import the
*adjuster* supplied the number, whereas on a cache hit *Kevin* supplied it,
from work Kevin paid for earlier. Marginal cost is near zero; average cost is
not. One sentence every surface must still survive: **"you are charged for
items Kevin prices."** A cache hit is Kevin pricing it.

---

## 6. Where to start

1. **Run ask 53 step zero.** Free, read-only, gates everything. Repeat rate
   across the corpus, split by whether `model` is present.
2. **Legal review of the API list** in section 1 — which are usable, at what
   cost, under what attribution requirements.
3. **Build the demand-driven cache** (ask 53 §1), which is the catalogue's
   first increment and useful on its own.
4. **Only then** consider seeding whole categories from a feed, chosen by what
   step 1 showed is actually repeated.

Related: `BACKEND-PROMPTS.md` asks 53 (cache + vendor failover) and 52 (the
tiers whose margins this improves). Domain rules 8b, 9c, 10 and 20 all bear on
it and are quoted above where they bite.
