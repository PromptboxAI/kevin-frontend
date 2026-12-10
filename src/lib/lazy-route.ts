import { lazy, type ComponentType } from 'react'

/**
 * React.lazy for a route, with the one failure a code-split app adds handled.
 *
 * A chunk's filename carries its content hash, so every deploy retires the old
 * names. A tab that was opened before the deploy still holds the old index and
 * asks for a chunk that no longer exists the first time it visits a split
 * route -- the import rejects, nothing catches it, and the screen goes blank.
 * This site deploys many times a day, so that tab is the normal case.
 *
 * Two steps, cheapest first.
 *
 * RETRY the same import once. Measured, not assumed: a dynamic import that
 * fails on a network error is NOT recorded as a failure in the module map, so
 * a second `import()` of the same specifier really does issue a second request
 * and really can succeed. Verified in Chromium against a server that answered
 * the first request 404 (and again at 503) and the second 200 -- attempt two
 * reached the server and resolved. Without that measurement this retry would
 * look like a plausible no-op, so: if you are tempted to delete it as dead,
 * re-run that experiment first.
 *
 * The retry is what the production incident of 2026-12-03 actually needed. The
 * blank /claims/{id}/processing was served the previous build's index, and the
 * chunk it asked for answered 200 to a plain fetch moments later -- the file
 * was there, the one request that mattered just lost the deploy-swap race.
 * A retry fixes that in 400ms with no reload and no lost form state.
 *
 * RELOAD once, only if the retry fails too. The cure for a chunk that is
 * genuinely gone is the new index, which a reload fetches. Reload ONCE: the
 * stamp stops a chunk that is missing for some other reason (an outage, a bad
 * build) from turning into a reload loop, and after that the error is thrown as
 * it would have been -- where components/RouteErrorBoundary.tsx catches it and
 * offers the reload as a button instead of painting a white page.
 *
 * Offline is left alone at both steps -- neither a retry nor a reload can
 * reach the network, and the service worker's cached shell would only fail the
 * same way.
 *
 * vercel.json keeps /assets/ out of the SPA rewrite for the same reason: a
 * missing chunk has to answer 404, not index.html with a 200.
 */
const STAMP = 'kevin:chunk-reload-at'
const ONCE_PER_MS = 10_000

/**
 * Long enough for an edge that is mid-swap to settle, short enough that it
 * reads as a slow page rather than a hang. The route is suspended for this
 * long, and the page being navigated away from stays up meanwhile.
 */
const RETRY_AFTER_MS = 400

/**
 * Read behind a call, not inline.
 *
 * Inline, TypeScript narrows `navigator.onLine` to `true` after the first
 * guard and then calls the second one dead (TS2367) -- but the two guards sit
 * on either side of an await, and a tab can lose the network inside it. The
 * narrowing is the unsound part, not the second check.
 */
function isOffline() {
  return navigator.onLine === false
}

function reloadedRecently() {
  try {
    return Date.now() - Number(sessionStorage.getItem(STAMP) ?? 0) < ONCE_PER_MS
  } catch {
    // No sessionStorage (private mode, blocked): we cannot tell, so do not loop.
    return true
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- React.lazy's own bound
export function lazyRoute<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  return lazy(() =>
    load().catch(async (first: unknown) => {
      if (isOffline()) throw first

      await new Promise((resolve) => setTimeout(resolve, RETRY_AFTER_MS))

      try {
        return await load()
      } catch (second: unknown) {
        if (isOffline() || reloadedRecently()) throw second
        sessionStorage.setItem(STAMP, String(Date.now()))
        window.location.reload()
        // Never settles: the page is on its way out, and rejecting here would
        // paint the error for the instant before it goes.
        return new Promise<{ default: T }>(() => {})
      }
    }),
  )
}

/**
 * Hand back the one-shot reload budget.
 *
 * For the Reload button on RouteErrorBoundary: pressing it IS a reload, so the
 * automatic one above would be suppressed by its own stamp for the next ten
 * seconds, and the load it lands on would get the retry but not the reload.
 * Clearing the stamp first means the next attempt gets the whole ladder again.
 *
 * Exported rather than letting the boundary write the key itself -- two copies
 * of a sessionStorage key that must agree, with nothing failing when they
 * drift, is how this file would quietly stop working.
 */
export function resetChunkReloadGuard(): void {
  try {
    sessionStorage.removeItem(STAMP)
  } catch {
    // Nothing to reset if sessionStorage is unavailable.
  }
}
