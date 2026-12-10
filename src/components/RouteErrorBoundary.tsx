import { Component, type ErrorInfo, type ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { resetChunkReloadGuard } from '../lib/lazy-route'

/**
 * The net under the routes, so a render that throws is a sentence and a button
 * instead of a white page.
 *
 * Every route in App.tsx is a lazyRoute, and lib/lazy-route.ts spends a retry
 * and then one reload trying to rescue a chunk that lost the deploy-swap race.
 * When both are spent it rethrows -- and before this component there was no
 * error boundary anywhere in src/, so that rethrow unmounted the whole tree:
 * #root with 0 children, document.body.innerText empty, one TypeError in the
 * console. That is the 2026-12-03 report, and an adjuster cannot act on it.
 *
 * Reload is the only offer, because for the failure this exists to catch it is
 * the only thing that works: the running page is holding a build whose chunks
 * are being retired, and nothing it does in-memory changes that.
 *
 * It catches NON-chunk render errors too -- it is a boundary, it cannot be
 * choosy -- so the copy asks what kind of error it got rather than blaming a
 * chunk for every bug. Both branches beat a blank screen, which is what each
 * of them used to do.
 */

function isChunkLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const text = `${error.name} ${error.message}`.toLowerCase()
  // Chromium, Firefox and Safari each word it differently; match all three
  // rather than the one we happened to see in the report.
  return (
    text.includes('dynamically imported module') ||
    text.includes('importing a module script failed') ||
    text.includes('error loading dynamically imported module') ||
    text.includes('chunkloaderror')
  )
}

type Props = { children: ReactNode }
type State = { error: unknown }

class RouteErrorBoundaryInner extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: unknown): State {
    return { error }
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    // Keep the stack reachable. The boundary stops the throw from reaching the
    // console on its own, and a silent boundary is worse to debug than a blank
    // page was.
    console.error('Route failed to render', error, info.componentStack)
  }

  render() {
    const { error } = this.state
    if (error === null) return this.props.children

    const chunk = isChunkLoadError(error)

    return (
      <div className="k-intake">
        <div className="k-intake-body">
          <div className="k-empty">
            <h2>{chunk ? 'This page needs a reload' : 'Something went wrong on this page'}</h2>
            <p>
              {chunk
                ? 'A new version of Kevin went out while this tab was open, so part of this page was no longer where this tab expected it. Reloading picks up the new version. Nothing on your claim is affected.'
                : 'This page stopped partway through loading. Reloading usually clears it. Nothing on your claim is affected.'}
            </p>
            <button
              type="button"
              className="k-btn"
              onClick={() => {
                resetChunkReloadGuard()
                window.location.reload()
              }}
            >
              Reload the page
            </button>
          </div>
        </div>
      </div>
    )
  }
}

/**
 * Keyed on the path, so the boundary resets when the adjuster navigates.
 *
 * A class boundary holds its error until something remounts it. Without the
 * key, one failed route left the message up for every later route in the
 * session -- the header links would appear to do nothing. React discards the
 * old instance when the key changes, which is exactly the reset.
 */
export default function RouteErrorBoundary({ children }: Props) {
  const { pathname } = useLocation()
  return <RouteErrorBoundaryInner key={pathname}>{children}</RouteErrorBoundaryInner>
}
