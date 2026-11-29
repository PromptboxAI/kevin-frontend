/**
 * What the chat panel does with what the server sends. No React, no fetch.
 *
 * The panel itself is markup and state; everything here is the part that can
 * be wrong in a way nobody notices — the four dead ends, the SSE frame
 * parser, and the reducer that has to THROW AWAY text it already rendered.
 * Tested by `scripts/test-bot-ui.mjs` (npm run test:bot-ui).
 *
 * Contract: BACKEND-ASKS 41 and the backend's BOT-PLAN.md, settled
 * 2026-11-20. Response shape:
 *
 *   { answer, sources[], blocked, reason, stage, cached, session_id }
 *
 * ⛔ FOUR DEAD ENDS, FOUR PIECES OF COPY, NONE OF THEM AN ERROR PAGE. The
 * photo demo set this precedent: `not_an_item`, `needs_adjuster`,
 * `budget_paused` and `no_price` each got their own sentence, because a
 * visitor who gets "something went wrong" assumes the product is broken when
 * it has in fact just declined to guess. Same discipline here.
 *
 * ⛔ A BLOCKED ANSWER NEVER EXPLAINS ITSELF. The guard's findings name the
 * things rule 10 keeps internal, so quoting one to a visitor would publish
 * exactly what the guard withheld. The copy below says nothing about why.
 */

/** Which bot the panel is talking to. */
export type BotAudience = 'public' | 'adjuster'

/**
 * Why there is no answer. `null` means there is one.
 *
 * - `no_match` — retrieval found nothing. The corpus has a floor on purpose:
 *   an answer assembled from the least irrelevant paragraphs is worse than a
 *   dead end.
 * - `guard`   — the answer broke a domain rule and was withheld.
 * - `refusal` — the model declined (Claude Haiku 5.5 has no server-side
 *   fallback, so the route handles this itself).
 * - `unavailable` — the bot is off or the service is down.
 */
export type BotReason = 'no_match' | 'guard' | 'refusal' | 'unavailable' | null

export type BotSource = {
  title: string
  /** `/docs/<slug>#anchor`, a route, or null for a claim row. */
  anchor: string | null
  kind: 'docs' | 'page' | 'row'
  /** Set when `kind` is `row`: the claim line this cites. Server-derived. */
  row_id: number | null
}

export type BotAnswer = {
  answer: string
  sources: BotSource[]
  blocked: boolean
  reason: BotReason
  stage: 'queued' | 'thinking' | 'done'
  cached: boolean
  session_id: string | null
}

/* -- the dead ends -------------------------------------------------------- */

type DeadEnd = { head: string; body: string }

/**
 * One per reason, per bot. The adjuster is a professional mid-claim and the
 * visitor is a stranger deciding whether to trust us, so the same dead end
 * wants different words — but neither gets an apology spiral, and neither
 * gets told the product is broken when it is working as designed.
 */
const DEAD_ENDS: Record<BotAudience, Record<Exclude<BotReason, null>, DeadEnd>> = {
  public: {
    no_match: {
      head: 'Not something I can answer from the site',
      body: 'I only answer from the published pages and the documentation, so I would rather say nothing than guess. The team can pick this up on a call.',
    },
    guard: {
      head: 'Better answered by a person',
      body: 'I could not give you that one with enough confidence to stand behind it. The docs cover most of it, and a quick call with the team covers the rest.',
    },
    refusal: {
      head: 'I will leave that one',
      body: 'Ask me about what Kevin does, what it costs, or how the export works, and I will be more use.',
    },
    unavailable: {
      head: 'The assistant is offline',
      body: 'The documentation is all still here, and the team answers email the same day.',
    },
  },
  adjuster: {
    no_match: {
      head: 'Nothing in the docs or this claim covers that',
      body: 'I answer from the documentation and the claim in front of me, and neither has it. If it is about a specific line, name the line number and I will read the row.',
    },
    guard: {
      head: 'Not confident enough to answer',
      body: 'The claim itself is the authority here — the worksheet row and its Source Link carry where the price came from.',
    },
    refusal: {
      head: 'I will leave that one',
      body: 'Ask me about a line, a total, or how a part of the worksheet works.',
    },
    unavailable: {
      head: 'The assistant is offline',
      body: 'Nothing about your claim is affected — this is the assistant only. The worksheet, pricing and exports are untouched.',
    },
  },
}

/** The copy for a dead end. Falls back to `unavailable`, never to nothing. */
export function deadEndCopy(audience: BotAudience, reason: BotReason): DeadEnd {
  if (!reason) return DEAD_ENDS[audience].unavailable
  return DEAD_ENDS[audience][reason] ?? DEAD_ENDS[audience].unavailable
}

/**
 * The dead end for an answer that came back, preferring the SERVER's wording
 * for the body when it sent one.
 *
 * Both sides carry a blocked message, and the server's is the one in the
 * request path — so when it supplies one, it wins, and the two guards cannot
 * tell a visitor two different things. The heading stays local because it is
 * voice rather than policy, and because the server sends one sentence.
 */
export function deadEndFor(
  audience: BotAudience,
  answer: Pick<BotAnswer, 'answer' | 'blocked' | 'reason'>,
): DeadEnd {
  const local = deadEndCopy(audience, answer.blocked ? 'guard' : answer.reason)
  const fromServer = answer.answer.trim()
  return fromServer ? { head: local.head, body: fromServer } : local
}

/** True when the answer may be rendered as prose rather than as a dead end. */
export function hasAnswer(a: Pick<BotAnswer, 'answer' | 'blocked' | 'reason'>): boolean {
  return !a.blocked && !a.reason && a.answer.trim().length > 0
}

/* -- the conversation ----------------------------------------------------- */

export type BotTurn = { role: 'user' | 'assistant'; content: string }

/**
 * A conversation is capped, and the cap is about cost and drift rather than
 * abuse: there is NO question cap (owner, 2026-11-20 — "why penalize a
 * user/potential user because other users are asking questions"). This caps
 * how much HISTORY rides along on each request, not how many questions a
 * person may ask. Past the cap the oldest turns fall off and the conversation
 * keeps going.
 */
export const MAX_HISTORY_TURNS = 12

/** The history to send: the most recent turns, oldest first, user-first. */
export function trimHistory(turns: readonly BotTurn[], max = MAX_HISTORY_TURNS): BotTurn[] {
  const tail = turns.slice(-max)
  // A history that opens on an assistant turn is a fragment of an exchange;
  // drop it so the model never sees an answer with no question.
  const start = tail.findIndex((t) => t.role === 'user')
  return start <= 0 ? tail : tail.slice(start)
}

/**
 * Whether this question needs a Turnstile token.
 *
 * Per SESSION, not per question (backend, 2026-11-20): Cloudflare caches a
 * solve per widget, so asking per question would re-mount the challenge on
 * every turn. Once the server has issued a session id, the id is the proof.
 *
 * ⛔ NEVER GATE ON A CHECK THE CLIENT CANNOT PERFORM. With no site key the
 * widget cannot draw, so gating on its token leaves the composer disabled
 * for ever — a panel that invites a question and refuses every one. Found by
 * running it: a dev build has no key, and the Ask button was dead with no
 * widget to explain why.
 *
 * Letting the question through is not a hole. The SERVER is the real gate
 * and it fails closed (DROP-DEMO-PLAN D3: no secret, no demo), so a missing
 * key turns into an honest dead end from the route rather than a UI that
 * silently stops working.
 */
export function needsHumanCheck(
  audience: BotAudience,
  sessionId: string | null,
  hasSiteKey = true,
): boolean {
  return audience === 'public' && !sessionId && hasSiteKey
}

/* -- streaming ------------------------------------------------------------ */

export type SseFrame = { event: string; data: string }

/**
 * Pull whole SSE frames out of a buffer, returning the frames and whatever is
 * left over.
 *
 * A network chunk has no relationship to a frame boundary: one read can carry
 * half a frame, three frames, or a frame split mid-word. Parsing per chunk
 * rather than per frame is the classic way to drop the last sentence of an
 * answer, so the leftover is returned rather than discarded.
 */
export function parseSse(buffer: string): { frames: SseFrame[]; rest: string } {
  const frames: SseFrame[] = []
  // Frames are separated by a blank line; \r\n tolerated for proxies that
  // rewrite line endings.
  const parts = buffer.split(/\r?\n\r?\n/)
  const rest = parts.pop() ?? ''

  for (const part of parts) {
    let event = 'message'
    const data: string[] = []
    for (const line of part.split(/\r?\n/)) {
      if (line.startsWith(':')) continue // a comment / keep-alive ping
      const colon = line.indexOf(':')
      const field = colon === -1 ? line : line.slice(0, colon)
      const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '')
      if (field === 'event') event = value
      else if (field === 'data') data.push(value)
    }
    if (data.length || event !== 'message') frames.push({ event, data: data.join('\n') })
  }

  return { frames, rest }
}

export type StreamState = {
  /** What to render right now. */
  text: string
  done: boolean
  blocked: boolean
  reason: BotReason
  sources: BotSource[]
  sessionId: string | null
}

export const EMPTY_STREAM: StreamState = {
  text: '',
  done: false,
  blocked: false,
  reason: null,
  sources: [],
  sessionId: null,
}

/**
 * Fold one frame into the stream state.
 *
 * ⛔ `blocked` CLEARS THE TEXT. The server buffers whole sentences and looks
 * 64 characters ahead — wider than the guard's 48-character negation window,
 * so a correct denial is never retracted mid-sentence — but a sentence can
 * still be judged only once it is complete. When the verdict goes against it,
 * what the reader already saw has to come off the screen. That retraction is
 * the price of streaming, and `BOT_STREAM=false` is how the owner declines to
 * pay it.
 *
 * Unknown events are ignored rather than thrown on: the route may grow frames
 * this build has never heard of, and a chat panel that white-screens on an
 * unrecognised keep-alive is worse than one that misses a feature.
 */
export function applyFrame(state: StreamState, frame: SseFrame): StreamState {
  switch (frame.event) {
    case 'message':
    case 'token':
    case 'delta':
      return { ...state, text: state.text + frame.data }

    // ⛔ The one frame that bites if it is wrong (backend, 2026-11-29). The
    // text already rendered is DISCARDED, and the event carries the message
    // to show in its place — the server's own wording, so the two guards do
    // not disagree about what a withheld answer says. No payload falls back
    // to the local copy in `deadEndCopy`.
    case 'blocked': {
      const meta = safeJson(frame.data)
      const message = typeof meta?.answer === 'string' ? meta.answer : ''
      return { ...state, text: message, blocked: true, reason: 'guard', done: true }
    }

    // Progress only ("queued", "thinking"). Named explicitly rather than
    // left to the default so the next reader can see it is ignored ON
    // PURPOSE: appending a stage to the transcript would write the word
    // "thinking" into the middle of the answer.
    case 'stage':
      return state

    case 'error':
      return { ...state, text: '', reason: 'unavailable', done: true }

    case 'meta': {
      // `{ session_id, sources, reason }` — whatever of it the route sends.
      const meta = safeJson(frame.data)
      if (!meta) return state
      return {
        ...state,
        sessionId: typeof meta.session_id === 'string' ? meta.session_id : state.sessionId,
        sources: Array.isArray(meta.sources) ? (meta.sources as BotSource[]) : state.sources,
        reason: (meta.reason as BotReason) ?? state.reason,
      }
    }

    case 'done': {
      const meta = safeJson(frame.data)
      return {
        ...state,
        done: true,
        sessionId: typeof meta?.session_id === 'string' ? meta.session_id : state.sessionId,
        sources: Array.isArray(meta?.sources) ? (meta.sources as BotSource[]) : state.sources,
        reason: (meta?.reason as BotReason) ?? state.reason,
      }
    }

    default:
      return state
  }
}

function safeJson(raw: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(raw)
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : null
  } catch {
    // A frame that is not JSON is not a reason to lose the answer.
    return null
  }
}

/** The finished stream as the same shape a non-streamed answer arrives in. */
export function streamToAnswer(state: StreamState): BotAnswer {
  return {
    answer: state.text,
    sources: state.sources,
    blocked: state.blocked,
    reason: state.reason,
    stage: state.done ? 'done' : 'thinking',
    cached: false,
    session_id: state.sessionId,
  }
}

/* -- where the public panel appears --------------------------------------- */

/**
 * Public routes that still get no launcher.
 *
 * - The auth pages are forms. A chat launcher floating over a sign-in field
 *   is noise at the worst moment.
 * - `/status` belongs to the service banner (rule 6b): when something is
 *   degraded, the answer is the banner, not a bot that reads yesterday's
 *   corpus.
 * - `/sample` and `/claims/sample` are the demo CLAIM — a priced inventory on
 *   screen. The website bot may never quote a price for an item, so it does
 *   not sit over one inviting the question.
 */
const NO_PANEL = new Set([
  '/sign-in',
  '/sign-up',
  '/forgot-password',
  '/reset-sent',
  '/reset-password',
  '/status',
  '/sample',
  '/claims/sample',
])

/**
 * Whether the public panel belongs on this route.
 *
 * Driven by the site's own route table rather than a hand-kept list here:
 * `publicRoutes` is `Object.keys(SEO_PAGES)`, the same source the corpus
 * harvests from, so a marketing page added tomorrow gets the panel without
 * anyone remembering this file. Docs articles are matched by prefix, since
 * they are generated from `DOC_NAV` and never appear in the route table
 * individually.
 *
 * Passed in rather than imported to keep this module import-free and
 * node-testable, the `src/lib/*-rules.ts` pattern.
 */
export function showsBotPanel(pathname: string, publicRoutes: readonly string[]): boolean {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  if (NO_PANEL.has(path)) return false
  if (path === '/docs' || path.startsWith('/docs/')) return true
  return publicRoutes.includes(path)
}

/* -- sources -------------------------------------------------------------- */

/**
 * What a citation links to. A docs passage has a real heading anchor; a
 * marketing page has only its route; a claim row opens the worksheet at the
 * line.
 *
 * Row ids are SERVER-DERIVED (backend, 2026-11-20): the route resolves line
 * numbers against the rows it supplied, so a line the model invented matches
 * nothing and never arrives here. The panel still guards the render, because
 * a link to `/claims/undefined` is a worse bug than a missing link.
 */
export function sourceHref(source: BotSource, claimId?: string): string | null {
  if (source.kind === 'row') {
    if (!claimId || source.row_id == null) return null
    return `/claims/${encodeURIComponent(claimId)}/worksheet?row=${source.row_id}`
  }
  return source.anchor && source.anchor.startsWith('/') ? source.anchor : null
}

/** Citations worth rendering: a working link, no duplicates, at most four. */
export function visibleSources(sources: readonly BotSource[], claimId?: string): BotSource[] {
  const seen = new Set<string>()
  const out: BotSource[] = []
  for (const source of sources) {
    const href = sourceHref(source, claimId)
    if (!href || seen.has(href)) continue
    seen.add(href)
    out.push(source)
    if (out.length === 4) break
  }
  return out
}
