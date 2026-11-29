import { useCallback, useEffect, useRef, useState } from 'react'
import { TurnstileBox } from './TurnstileBox'
import { TURNSTILE_SITE_KEY } from '../lib/env'
import { askBot, isBotConfigured, readSessionId } from '../lib/bot'
import {
  deadEndFor,
  hasAnswer,
  needsHumanCheck,
  sourceHref,
  visibleSources,
  type BotAnswer,
  type BotAudience,
  type BotTurn,
} from '../lib/bot-ui-rules'

/**
 * The chat panel. One component, two bots.
 *
 * `audience="public"`   — kevin.co visitors. Answers from the published pages
 *                         and the docs. Never quotes a price for an item,
 *                         because it has no claim in front of it.
 * `audience="adjuster"` — signed in, inside a claim. Same corpus plus that
 *                         claim's lines, and READ-ONLY: it can explain a row,
 *                         it cannot change one.
 *
 * What makes this different from a generic chat widget, and why the fiddly
 * parts are in `bot-ui-rules.ts` rather than here:
 *
 * - **A dead end is not an error.** Four reasons, four pieces of copy, none
 *   of which says "something went wrong" — the discipline the photo demo set
 *   with `not_priced`.
 * - **A blocked answer is retracted, not explained.** The server withholds an
 *   answer that would break a locked domain rule; the panel shows the dead
 *   end and never the reason, because the reasons name what rule 10 keeps
 *   internal.
 * - **The human check is once per session**, not per question.
 *
 * Interactions and production wiring: INTERACTIONS.md, "Chat panel".
 */

type Entry =
  | { kind: 'turn'; role: 'user' | 'assistant'; content: string }
  | { kind: 'dead-end'; head: string; body: string }
  | { kind: 'answer'; answer: BotAnswer }

export function BotPanel({
  audience = 'public',
  claimId,
}: {
  audience?: BotAudience
  claimId?: string
}) {
  const [open, setOpen] = useState(false)
  const [entries, setEntries] = useState<Entry[]>([])
  const [question, setQuestion] = useState('')
  const [pending, setPending] = useState(false)
  const [token, setToken] = useState<string | null>(null)
  const [checkError, setCheckError] = useState<string | null>(null)
  // Bumped to force a genuinely NEW Turnstile widget: tokens are single-use
  // and Cloudflare caches a solve per widget.
  const [checkNonce, setCheckNonce] = useState(0)
  // Read once during render rather than in a mount effect: `readSessionId`
  // catches its own failures and answers null, including during the
  // prerender where `sessionStorage` does not exist. Nothing the session id
  // affects is rendered while the panel is closed, so there is no hydration
  // mismatch to create — and an effect here would be a second render on
  // every page load for a value that never changes behind our back.
  const [sessionId, setSessionId] = useState<string | null>(() => readSessionId())

  const transcript = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)

  // Follow the conversation as it grows, and put the cursor where the next
  // question goes when the panel opens.
  useEffect(() => {
    if (!open) return
    transcript.current?.scrollTo({ top: transcript.current.scrollHeight, behavior: 'smooth' })
  }, [entries, open, pending])

  useEffect(() => {
    if (open) input.current?.focus()
  }, [open])

  // Escape closes the panel, the convention every other overlay here follows.
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  const handleToken = useCallback((t: string | null) => {
    setToken(t)
    setCheckError(null)
  }, [])

  const handleCheckError = useCallback((code: string) => {
    setToken(null)
    setCheckError(code)
    console.error('[bot] Turnstile failed:', code, { at: new Date().toISOString() })
  }, [])

  // `Boolean(TURNSTILE_SITE_KEY)`: without a key the widget cannot draw, and
  // gating on its token would disable the composer for ever. The server is
  // the real gate and fails closed either way.
  const checkNeeded = needsHumanCheck(audience, sessionId, Boolean(TURNSTILE_SITE_KEY))
  const blockedOnCheck = checkNeeded && !token
  const canSend = question.trim().length > 1 && !pending && !blockedOnCheck

  async function send() {
    const asked = question.trim()
    if (!asked || pending) return

    const history: BotTurn[] = entries
      .filter((e): e is Extract<Entry, { kind: 'turn' }> => e.kind === 'turn')
      .map((e) => ({ role: e.role, content: e.content }))

    setEntries((prev) => [...prev, { kind: 'turn', role: 'user', content: asked }])
    setQuestion('')
    setPending(true)

    const answer = await askBot({
      question: asked,
      audience,
      history,
      claimId,
      turnstileToken: token,
    })

    setPending(false)
    // The token is spent either way; a new question needs a new widget.
    setToken(null)
    setCheckNonce((n) => n + 1)
    if (answer.session_id) setSessionId(answer.session_id)

    setEntries((prev) => [
      ...prev,
      hasAnswer(answer)
        ? { kind: 'answer', answer }
        : // `deadEndFor`, not `deadEndCopy`: when the server sent its own
          // wording for a withheld answer, that is the one the visitor sees,
          // so the two guards never say two different things.
          { kind: 'dead-end', ...deadEndFor(audience, answer) },
    ])
  }

  // No API, no bot. A launcher that answers nothing is worse than no
  // launcher — and `BOT_ENABLED` can still turn both bots off server-side,
  // which arrives as the `unavailable` dead end rather than a broken panel.
  if (!isBotConfigured) return null

  const title = audience === 'adjuster' ? 'Ask about this claim' : 'Ask about Kevin'

  return (
    <>
      <button
        type="button"
        className="k-bot-launch"
        aria-expanded={open}
        aria-controls="k-bot-panel"
        onClick={() => setOpen((v) => !v)}
      >
        {open ? 'Close' : title}
      </button>

      {open && (
        <section id="k-bot-panel" className="k-bot" role="dialog" aria-label={title}>
          <header className="k-bot-hd">
            <span className="k-bot-ttl">{title}</span>
            <button type="button" className="k-bot-x" onClick={() => setOpen(false)} aria-label="Close">
              ×
            </button>
          </header>

          <div className="k-bot-body" ref={transcript}>
            {entries.length === 0 && (
              <p className="k-bot-empty">
                {audience === 'adjuster'
                  ? 'Ask why a line is priced the way it is, which rows still need a price, or how part of the worksheet works. I read this claim and the documentation, and I never change a line.'
                  : 'Ask what Kevin does, what it costs, or how it compares. I answer from the pages and the documentation on this site, and I link to where each answer came from.'}
              </p>
            )}

            {entries.map((entry, i) =>
              entry.kind === 'turn' ? (
                <p key={i} className={entry.role === 'user' ? 'k-bot-you' : 'k-bot-says'}>
                  {entry.content}
                </p>
              ) : entry.kind === 'dead-end' ? (
                <div key={i} className="k-bot-dead">
                  <strong className="k-bot-dead-h">{entry.head}</strong>
                  <span className="k-bot-dead-b">{entry.body}</span>
                </div>
              ) : (
                <div key={i} className="k-bot-says">
                  <p className="k-bot-text">{entry.answer.answer}</p>
                  <Sources answer={entry.answer} claimId={claimId} />
                </div>
              ),
            )}

            {pending && (
              <p className="k-bot-wait" aria-live="polite">
                Reading the documentation…
              </p>
            )}
          </div>

          <div className="k-bot-foot">
            {blockedOnCheck && (
              <div className="k-bot-check">
                <span className="k-bot-check-l">One quick check before the first question.</span>
                <TurnstileBox key={checkNonce} onToken={handleToken} onError={handleCheckError} />
                {checkError && <span className="k-bot-check-e">The check would not clear ({checkError}).</span>}
              </div>
            )}

            <div className="k-bot-ask">
              <textarea
                ref={input}
                className="k-bot-in"
                rows={2}
                value={question}
                placeholder={audience === 'adjuster' ? 'Why is line 0070 priced at that?' : 'What does Kevin cost?'}
                onChange={(e) => setQuestion(e.target.value)}
                onKeyDown={(e) => {
                  // Enter sends, Shift+Enter is a newline — the convention
                  // every chat box has trained people to expect.
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    if (canSend) void send()
                  }
                }}
              />
              <button type="button" className="k-bot-send" disabled={!canSend} onClick={() => void send()}>
                Ask
              </button>
            </div>

            <p className="k-bot-fine">
              {audience === 'adjuster'
                ? 'Read-only. It explains the claim; it never changes a line.'
                : 'Answers come from this site. For anything about a specific claim, sign in.'}
            </p>
          </div>
        </section>
      )}
    </>
  )
}

/** Where the answer came from. No citations, no list — never an empty box. */
function Sources({ answer, claimId }: { answer: BotAnswer; claimId?: string }) {
  const sources = visibleSources(answer.sources, claimId)
  if (!sources.length) return null
  return (
    <ul className="k-bot-src">
      {sources.map((source, i) => {
        const href = sourceHref(source, claimId)
        return (
          <li key={i}>
            <a href={href ?? undefined}>{source.title}</a>
          </li>
        )
      })}
    </ul>
  )
}
