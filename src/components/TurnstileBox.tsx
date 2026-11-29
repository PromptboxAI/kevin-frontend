import { useEffect, useRef } from 'react'
import { TURNSTILE_SITE_KEY } from '../lib/env'

/**
 * The human check — a Cloudflare Turnstile widget.
 *
 * Behaviour (and the comments) come from the one in `PhotoDropDemo.tsx`,
 * which earned them in production. Two things that are not obvious and cost
 * real debugging there:
 *
 * - **The error code is the whole diagnosis.** 400020 is a bad site key,
 *   300xxx an execution error, 600xxx a challenge the browser did not pass.
 *   Discarding it leaves a live failure with no trace of which it was, so it
 *   is handed to the caller.
 * - **A token is single-use and Cloudflare caches a solve per widget.** To
 *   get a genuinely new token you must remount the widget, which the caller
 *   does by changing `key`. Calling `reset()` on an unmounted widget throws
 *   "Nothing to reset found for provided container".
 *
 * ⛔ TWO COPIES EXIST. `PhotoDropDemo.tsx` still has its own; this one was
 * written for the chat panel rather than refactoring a live lead-gen surface
 * that cannot be verified from here without a real site key and backend.
 * They should become one — see CHATBOT-PLAN.md §8 — and this comment is the
 * reminder, because two copies of anything is how this repo has been bitten
 * before.
 *
 * Renders nothing without a site key: the widget cannot draw without one, and
 * the server fails closed anyway, so a visitor sees the panel's own "offline"
 * copy rather than an empty box that never resolves.
 */
export function TurnstileBox({
  onToken,
  onError,
  className = 'k-bot-turnstile',
}: {
  onToken: (token: string | null) => void
  onError: (code: string) => void
  className?: string
}) {
  const box = useRef<HTMLDivElement>(null)
  const widget = useRef<string | null>(null)

  useEffect(() => {
    if (!TURNSTILE_SITE_KEY) return
    let cancelled = false

    const mount = () => {
      if (cancelled || !box.current || !window.turnstile || widget.current) return
      widget.current = window.turnstile.render(box.current, {
        sitekey: TURNSTILE_SITE_KEY,
        callback: (t: string) => onToken(t),
        'expired-callback': () => onToken(null),
        'error-callback': (code: unknown) => {
          onToken(null)
          onError(String(code ?? 'unknown'))
        },
        theme: 'light',
      })
    }

    if (window.turnstile) {
      mount()
    } else {
      const existing = document.querySelector<HTMLScriptElement>('script[data-turnstile]')
      if (existing) {
        existing.addEventListener('load', mount)
      } else {
        const s = document.createElement('script')
        s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js'
        s.async = true
        s.defer = true
        s.dataset.turnstile = 'true'
        s.addEventListener('load', mount)
        document.head.appendChild(s)
      }
    }

    return () => {
      cancelled = true
      if (widget.current && window.turnstile) {
        try {
          window.turnstile.remove(widget.current)
        } catch {
          /* already gone; removing a widget is housekeeping, never fatal */
        }
      }
      widget.current = null
    }
  }, [onToken, onError])

  if (!TURNSTILE_SITE_KEY) return null
  return <div className={className} ref={box} />
}
