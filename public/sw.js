/* eslint-disable no-undef */
/**
 * App-shell cache, so /capture LOADS with no signal.
 *
 * The offline queue already survives a reload — but only if the page itself can
 * be fetched. Without this, an adjuster who closes the tab in a basement gets a
 * browser error page and 40 photos they cannot reach.
 *
 * This file is intentionally small and boring. A service worker is the one
 * thing in a web app that can serve stale code to every user at once, so every
 * rule below exists to bound that.
 */

const CACHE = 'kevin-shell-v1'

/**
 * The shell, cached at install so the FIRST offline load works.
 *
 * Only routes, not bundles: Vite hashes asset filenames, and this file is
 * static, so it cannot know them. The hashed assets are cached as they are
 * requested instead — which is safe here because a phone must pair ONLINE
 * before it can capture anything, so the shell is always warm by the time it
 * matters.
 */
const SHELL = ['/', '/capture', '/pair']

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) =>
      // Best-effort: one 404 must not fail the whole install and leave the
      // worker unregistered.
      Promise.allSettled(SHELL.map((url) => cache.add(url))),
    ),
  )
  // NOTE: no skipWaiting(). A new worker waits for every tab to close.
  // Activating mid-session would swap the JS bundle under someone holding
  // queued photos, and "my app changed while I was shooting" is not a trade
  // worth making for a faster rollout.
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

/**
 * One retry for a build asset, then give up and answer honestly.
 *
 * Deliberately NOT a loop and not a long backoff: a chunk that is genuinely
 * gone must still fail, and fail quickly, so lib/lazy-route.ts can escalate to
 * its one reload and RouteErrorBoundary can offer the button. This only buys
 * back the request that lost a race it should have won.
 *
 * A failing asset is never cached, on either attempt -- a 404 stored under a
 * hashed name would outlive the deploy that caused it.
 */
const ASSET_RETRY_AFTER_MS = 400

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function fetchAssetWithOneRetry(request) {
  let first
  try {
    first = await fetch(request)
  } catch {
    // Network rejected outright (offline, connection dropped mid-deploy).
    await wait(ASSET_RETRY_AFTER_MS)
    // May reject again; respondWith then surfaces a network error, exactly as
    // it did before this retry existed.
    return fetch(request, { cache: 'reload' })
  }

  if (first.ok) {
    const copy = first.clone()
    caches.open(CACHE).then((cache) => cache.put(request, copy))
    return first
  }

  await wait(ASSET_RETRY_AFTER_MS)
  try {
    const second = await fetch(request, { cache: 'reload' })
    if (second.ok) {
      const copy = second.clone()
      caches.open(CACHE).then((cache) => cache.put(request, copy))
      return second
    }
    return second
  } catch {
    // Keep the first, real answer rather than inventing one.
    return first
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request

  // Only same-origin GETs. The API lives on another origin and its responses
  // are per-credential and short-lived -- caching any of it would be a way to
  // serve one adjuster another's data, or a signed URL after it expired.
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return

  /**
   * Navigations: network first.
   *
   * Fresh HTML whenever there is signal, so a deploy is picked up on the next
   * load rather than whenever a cache happens to expire. The cache is the
   * fallback, which is the whole point -- and it falls back to the SHELL entry
   * rather than the exact URL, because /capture is a client route and any
   * cached shell can render it.
   */
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          // Only cache a document that IS one. Without this an error page --
          // a Vercel bot-challenge, a 500, a maintenance page -- was stored
          // under this URL and became the offline fallback below. Navigations
          // are network first, so it did not surface while the network was
          // healthy; it surfaced on the loads where fetch rejected, which is
          // exactly when the fallback is supposed to save you. That is the
          // blank first load seen on kevin.co: right again on retry, no JS
          // error to explain it, and nothing the visitor could do about it.
          //
          // A good response overwrites the entry, so a browser already
          // holding a poisoned one heals on its next successful load -- no
          // cache version bump needed to clear it.
          //
          // Scoped to navigations on purpose. Navigations are same-origin
          // documents, where `ok` means what it looks like. A blanket rule
          // would be wrong for cross-origin responses, which come back opaque
          // with ok === false and status 0. (The /assets/ branch below is
          // same-origin and carries its own ok check already.)
          if (response.ok) {
            const copy = response.clone()
            caches.open(CACHE).then((cache) => cache.put(request, copy))
          }
          return response
        })
        .catch(() =>
          caches
            .match(request)
            .then((hit) => hit || caches.match('/capture'))
            .then((hit) => hit || caches.match('/'))
            .then(
              (hit) =>
                hit ||
                new Response('<h1>Offline</h1><p>Reopen once you have signal.</p>', {
                  headers: { 'Content-Type': 'text/html' },
                  status: 503,
                }),
            ),
        ),
    )
    return
  }

  /**
   * Hashed build assets: cache first, then network with ONE retry.
   *
   * Vite fingerprints these, so a given URL's bytes never change -- serving
   * from cache cannot go stale, and a new build simply requests new names.
   *
   * The retry is for the deploy-swap window. A tab holding the previous build
   * asks for that build's asset names while the edge has already moved to the
   * new deployment, and for a moment the name answers 404 even though the file
   * is really there -- on 2026-12-03 a blank /claims/{id}/processing was
   * traced to exactly that, with a plain fetch of the same chunk returning 200
   * moments later.
   *
   * Retrying HERE and not only in the page is what covers the stylesheet. The
   * page can retry a dynamic import (lib/lazy-route.ts does), but a <link rel
   * =stylesheet> that fails has no such hook: it stays in document.styleSheets
   * with cssRules.length === 0 and the screen renders unstyled, which is the
   * second symptom from that same report. One retry at the fetch layer covers
   * every asset kind, scripts and stylesheets alike.
   *
   * `cache: 'reload'` on the retry, because the first answer was a 404 and
   * vercel.json puts `immutable, max-age=31536000` on everything under
   * /assets/. If that header reaches the 404 as well, re-requesting normally
   * would be answered from the browser's own HTTP cache for a year and this
   * retry would be theatre. Bypassing the HTTP cache costs nothing on a path
   * that is already failing, so it is not worth leaving to chance.
   */
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(request).then((hit) => hit || fetchAssetWithOneRetry(request)),
    )
    return
  }

  // Everything else same-origin (icons, fonts): network, falling back to cache.
  event.respondWith(fetch(request).catch(() => caches.match(request)))
})
