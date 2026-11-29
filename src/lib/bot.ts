import { ApiError, api } from './api'
import { API_BASE_URL, isApiConfigured } from './env'
import {
  EMPTY_STREAM,
  applyFrame,
  parseSse,
  streamToAnswer,
  trimHistory,
  type BotAnswer,
  type BotAudience,
  type BotTurn,
  type StreamState,
} from './bot-ui-rules'

/**
 * The chat client. Two routes, one shape.
 *
 *   POST /v1/bot/ask                      anonymous, Turnstile on question one
 *   POST /v1/claims/{claim_id}/bot/ask    signed in, read-only, claim-scoped
 *
 * Contract: BACKEND-ASKS 41 and the backend's BOT-PLAN.md (2026-11-20). The
 * decision logic lives in `bot-ui-rules.ts`, which has no imports and is
 * tested under node; this file is the wire.
 *
 * ⛔ A `claim_id` IN THE BODY IS IGNORED by the server — the claim comes from
 * the path and the session, checked against the caller's own account. Do not
 * add one back "for clarity": it would read as though the client could choose
 * the claim, which is exactly what the route refuses to allow.
 *
 * ⛔ THE SERVER'S GUARD IS THE AUTHORITATIVE ONE (`services/bot_guard.py`).
 * `bot-guard-rules.ts` stays as a UI pre-check, because a guard that runs
 * only in the browser is not a guard: a direct POST skips it, and by then the
 * answer has been generated and billed.
 */

/** Where the session id lives. Per tab: a conversation is not a login. */
const SESSION_KEY = 'kevin.bot.session'

export function readSessionId(): string | null {
  try {
    return sessionStorage.getItem(SESSION_KEY)
  } catch {
    // Private mode, or storage the page is not allowed to touch. The bot
    // still works — the visitor is simply asked for the human check again.
    return null
  }
}

export function writeSessionId(id: string | null): void {
  try {
    if (id) sessionStorage.setItem(SESSION_KEY, id)
    else sessionStorage.removeItem(SESSION_KEY)
  } catch {
    /* see readSessionId */
  }
}

export type AskInput = {
  question: string
  audience: BotAudience
  history: readonly BotTurn[]
  /** Required for the adjuster bot; ignored by the public one. */
  claimId?: string
  /** From the Turnstile widget, on the first question of a session only. */
  turnstileToken?: string | null
}

function pathFor(input: AskInput): string {
  return input.audience === 'adjuster' && input.claimId
    ? `/v1/claims/${encodeURIComponent(input.claimId)}/bot/ask`
    : '/v1/bot/ask'
}

function bodyFor(input: AskInput) {
  const sessionId = readSessionId()
  return {
    question: input.question,
    history: trimHistory(input.history),
    ...(input.turnstileToken ? { turnstile_token: input.turnstileToken } : {}),
    ...(sessionId ? { session_id: sessionId } : {}),
  }
}

/**
 * The bot is OFF until the backend says otherwise (`BOT_ENABLED`), and the
 * panel must not render a launcher that answers nothing. Without an API base
 * there is no bot at all, which is also true of every other screen.
 */
export const isBotConfigured = isApiConfigured

/** Ask, and get the whole answer at once. The default path. */
export async function askBot(input: AskInput): Promise<BotAnswer> {
  try {
    const answer = await api.post<BotAnswer>(pathFor(input), { json: bodyFor(input) })
    if (answer.session_id) writeSessionId(answer.session_id)
    return answer
  } catch (error) {
    return failureToAnswer(error)
  }
}

/**
 * A thrown request becomes a dead end rather than a stack trace.
 *
 * Status is what we branch on, never the message text (`api.ts` normalises
 * every failure into `ApiError` for exactly this). A 403 is the human check
 * failing — the one case worth distinguishing, because the panel can re-mount
 * the widget and let the visitor try again instead of telling them the
 * assistant is down.
 */
function failureToAnswer(error: unknown): BotAnswer {
  const status = error instanceof ApiError ? error.status : 0
  const base: BotAnswer = {
    answer: '',
    sources: [],
    blocked: false,
    reason: 'unavailable',
    stage: 'done',
    cached: false,
    session_id: null,
  }
  if (status === 403) {
    // The session's human check expired or was refused. Drop the id so the
    // next question asks for a fresh one.
    writeSessionId(null)
    return { ...base, reason: 'refusal' }
  }
  return base
}

/**
 * Ask, and render the answer as it arrives.
 *
 * ⛔ NOT `EventSource`: it is GET-only and this is a POST. So the stream is a
 * fetch whose body is read as a `ReadableStream` and fed through the frame
 * parser in `bot-ui-rules.ts`.
 *
 * `onState` is called on every frame, including the one that CLEARS the text
 * — see `applyFrame`. Render straight from the state it hands you rather than
 * appending to your own buffer, or a retracted sentence stays on screen.
 *
 * Returns the finished answer. Aborting via `signal` resolves with whatever
 * had arrived, which the caller is free to discard.
 */
export async function streamBot(
  input: AskInput,
  onState: (state: StreamState) => void,
  signal?: AbortSignal,
): Promise<BotAnswer> {
  let state = EMPTY_STREAM

  try {
    const response = await fetch(`${API_BASE_URL}${pathFor(input)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({ ...bodyFor(input), stream: true }),
      signal,
    })

    if (!response.ok || !response.body) {
      throw new ApiError(response.status, response.statusText, null, null)
    }

    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    let buffer = ''

    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += value
      const { frames, rest } = parseSse(buffer)
      buffer = rest
      for (const frame of frames) {
        state = applyFrame(state, frame)
        onState(state)
      }
      if (state.done) break
    }

    if (state.sessionId) writeSessionId(state.sessionId)
    return streamToAnswer(state)
  } catch (error) {
    if (signal?.aborted) return streamToAnswer(state)
    return failureToAnswer(error)
  }
}
