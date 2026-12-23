import { API_BASE_URL } from './env'
import { isAuthConfigured } from './env'
import { getSupabase } from './supabase'

/** FastAPI's error shape: { detail: string | FieldError[] } */
export class ApiError extends Error {
  readonly status: number
  readonly detail: unknown
  readonly requestId: string | null
  /** Seconds to wait, from the Retry-After header on a 429. */
  readonly retryAfter: number | null

  constructor(
    status: number,
    detail: unknown,
    requestId: string | null,
    retryAfter: number | null = null,
  ) {
    super(typeof detail === 'string' ? detail : `HTTP ${status}`)
    this.name = 'ApiError'
    this.status = status
    this.detail = detail
    this.requestId = requestId
    this.retryAfter = retryAfter
  }

  /**
   * A message worth showing.
   *
   * A 422's `detail` is FastAPI's array of validation objects, and String()ing
   * it renders "[object Object]" -- which told us a create had failed but not
   * which field the API rejected. This names the field and the reason.
   */
  get message422(): string {
    const d = this.detail
    if (typeof d === 'string') return d
    if (Array.isArray(d)) {
      return d
        .map((e) => {
          const item = e as { loc?: unknown[]; msg?: string; type?: string }
          const field = Array.isArray(item.loc)
            ? item.loc.filter((p) => p !== 'body').join('.')
            : ''
          return [field, item.msg ?? item.type ?? 'invalid'].filter(Boolean).join(': ')
        })
        .join(' · ')
    }
    try {
      return JSON.stringify(d)
    } catch {
      return `HTTP ${this.status}`
    }
  }

  /** 404 is deliberately "not found OR not yours" -- never distinguish them. */
  get isMissing() {
    return this.status === 404
  }
  get isUnauthenticated() {
    return this.status === 401
  }
  get isRateLimited() {
    return this.status === 429
  }
}

/**
 * A react-query `retry` for reads where a 404 is an ANSWER, not a blip.
 *
 * The default retries every failure three times with backoff -- about seven
 * seconds -- so a claim URL that does not exist sat on a live-looking
 * worksheet, slug for a title and Export in reach, before the error landed.
 * Anything else still gets the default three tries.
 */
export function retryUnlessMissing(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiError && error.isMissing) return false
  return failureCount < 3
}

/** Goes on retrying a throttled read this many times. See `request`. */
const RATE_LIMIT_RETRIES = 2
/** Longest Retry-After we will actually sit out, in seconds. */
const MAX_RETRY_AFTER_S = 60

type Options = Omit<RequestInit, 'body'> & {
  /** JSON body. Omit for multipart -- pass a FormData as `form` instead. */
  json?: unknown
  form?: FormData
  /** Retries on 429 honouring Retry-After. Reads are safe to retry; writes are not. */
  retryOnRateLimit?: boolean
}

/**
 * While the public sample claim is on screen, every API call goes out WITHOUT
 * the signed-in user's token.
 *
 * The sample is served to anonymous callers. Send a token and the backend
 * reads the call as "one of MY claims" and answers 404 -- measured on
 * 2026-09-11: /v1/claims/sample, its rooms, photos and proposals, and
 * /v1/claim_items/{id} for its rows were all 200 anonymous and 404 signed in.
 * So a signed-in adjuster who clicked "See a finished claim" got "Claim not
 * found", and the item panel could not open a row. A path rule cannot catch
 * it -- /v1/claim_items/8081 does not say "sample" -- so the worksheet sets
 * this for as long as it shows the sample, and clears it on the way out.
 */
let anonymousMode = false
/**
 * True while a public surface is on screen (today: the sample claim), which
 * means every request goes out WITHOUT the signed-in user's token. A component
 * that needs an identity has nothing to ask for -- see AppHeader.
 */
export function isAnonymous(): boolean {
  return anonymousMode
}

export function setAnonymousMode(on: boolean) {
  anonymousMode = on
}

/**
 * Calls about the VIEWER, not the claim, keep the token even in anonymous
 * mode: /v1/me is the signed-in account (the header's avatar reads it), and
 * sending it anonymously just 401s and caches that as the account.
 */
function keepsToken(path: string): boolean {
  return path === '/v1/me' || path.startsWith('/v1/me?') || path.startsWith('/v1/me/')
}

async function authHeader(path: string): Promise<Record<string, string>> {
  // Public routes (the client portal) run with no session and no Supabase keys.
  if (!isAuthConfigured || (anonymousMode && !keepsToken(path))) return {}
  const { data } = await getSupabase().auth.getSession()
  const token = data.session?.access_token
  return token ? { Authorization: `Bearer ${token}` } : {}
}

/**
 * One place where every backend call gets its auth header, correlation id and
 * error normalisation. Branch on ApiError.status, never on message text.
 */
export async function request<T>(path: string, options: Options = {}): Promise<T> {
  const { json, form, retryOnRateLimit = false, headers, ...init } = options

  const send = async (): Promise<Response> => {
    const merged: Record<string, string> = {
      ...(await authHeader(path)),
      // Echoed back by the backend; log it to make support trivial.
      'X-Request-ID': crypto.randomUUID(),
      ...(headers as Record<string, string> | undefined),
    }
    // Content-Type is set by the browser for FormData (it carries the boundary).
    if (json !== undefined) merged['Content-Type'] = 'application/json'

    return fetch(`${API_BASE_URL}${path}`, {
      ...init,
      headers: merged,
      body: form ?? (json !== undefined ? JSON.stringify(json) : undefined),
    })
  }

  let response = await send()

  /*
   * TWICE, not once. The limit is a fixed 120 requests per 60s across the
   * whole server, so a single retry is only enough when THIS request is the
   * thing that blew the budget. It usually is not: the worksheet refetches
   * every loaded page at once, so a big claim arrives as a burst of twenty-odd
   * reads that all 429 together and then all retry together, into a window
   * their own siblings are still filling. The owner saw "Could not load items.
   * HTTP 429" on a 2,505-line claim and had to press Retry two or three times
   * to get in -- each press being exactly this, by hand. The poll that caused
   * the burst now scales with the claim (WorksheetPage), which is the actual
   * fix; this is the belt to its braces, and costs nothing when nothing is
   * throttled.
   */
  for (let attempt = 0; attempt < RATE_LIMIT_RETRIES; attempt += 1) {
    if (response.status !== 429 || !retryOnRateLimit) break
    // Capped: Retry-After is the server's word and a bad one would otherwise
    // hang the request for as long as it liked.
    const wait = Math.min(MAX_RETRY_AFTER_S, Number(response.headers.get('Retry-After') ?? 1))
    await new Promise((resolve) => setTimeout(resolve, wait * 1000))
    response = await send()
  }

  const requestId = response.headers.get('X-Request-ID')

  if (!response.ok) {
    let detail: unknown = response.statusText
    try {
      detail = (await response.json()).detail
    } catch {
      /* non-JSON error body (gateway timeout, proxy page) */
    }
    const retryAfter = response.headers.get('Retry-After')
    throw new ApiError(response.status, detail, requestId, retryAfter ? Number(retryAfter) : null)
  }

  if (response.status === 204) return undefined as T
  return (await response.json()) as T
}

export const api = {
  get: <T>(path: string, options?: Options) =>
    request<T>(path, { ...options, method: 'GET', retryOnRateLimit: true }),
  post: <T>(path: string, options?: Options) => request<T>(path, { ...options, method: 'POST' }),
  patch: <T>(path: string, options?: Options) => request<T>(path, { ...options, method: 'PATCH' }),
  /** PUT /v1/me/logo: an account has ONE logo and re-uploading replaces it. */
  put: <T>(path: string, options?: Options) => request<T>(path, { ...options, method: 'PUT' }),
  delete: <T>(path: string, options?: Options) => request<T>(path, { ...options, method: 'DELETE' }),
}

/**
 * The client portal is token-scoped and unauthenticated -- a separate router on
 * the backend with no require_user. A dead link (unknown, expired or revoked)
 * answers 410, deliberately distinct from a 404 dead route, and all three
 * causes are indistinguishable by design so a holder cannot probe them.
 */
export const portal = {
  get: <T>(token: string, path = '') =>
    request<T>(`/p/${encodeURIComponent(token)}${path}`, {
      method: 'GET',
      retryOnRateLimit: true,
    }),
  post: <T>(token: string, path = '', options?: Options) =>
    request<T>(`/p/${encodeURIComponent(token)}${path}`, { ...options, method: 'POST' }),
  patch: <T>(token: string, path = '', options?: Options) =>
    request<T>(`/p/${encodeURIComponent(token)}${path}`, { ...options, method: 'PATCH' }),
}

/**
 * Exports are server-generated binaries (xlsx | pdf) with a
 * Content-Disposition filename -- not JSON, so they bypass request().
 *
 * Fetching is separate from what happens next, because "download it" and
 * "print it" are different endings to the same request.
 */
async function fetchBinary(
  path: string,
): Promise<{ blob: Blob; filename: string | null; headers: Headers }> {
  const { data } = await (await import('./supabase')).getSupabase().auth.getSession()
  const token = anonymousMode ? undefined : data.session?.access_token
  const response = await fetch(`${API_BASE_URL}${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })
  if (!response.ok) {
    throw new ApiError(response.status, await response.text(), response.headers.get('X-Request-ID'))
  }
  const disposition = response.headers.get('Content-Disposition') ?? ''
  const match = /filename="?([^"]+)"?/.exec(disposition)
  return { blob: await response.blob(), filename: match?.[1] ?? null, headers: response.headers }
}

/**
 * `verify` runs on the response headers BEFORE anything is saved, and a throw
 * from it means no file is written. That ordering is the point: a check made
 * after the save can only apologise, and the one caller that needs this is
 * withholding pricing from a document bound for a client (ask 49).
 */
/**
 * Save a blob we are already holding, under a given name.
 *
 * Split out of `downloadBinary` so a second click on Export can re-save the
 * file the first click produced, instead of making the server render it
 * again (owner, 2026-12-23).
 */
/**
 * Start a download from a signed URL whose response is an attachment.
 *
 * An anchor click rather than a location assignment: the response carries
 * `Content-Disposition: attachment`, so the page stays where it is, and the
 * page keeps whatever state the person had on screen.
 */
export function saveFromUrl(url: string): void {
  const link = document.createElement('a')
  link.href = url
  link.rel = 'noopener'
  document.body.appendChild(link)
  link.click()
  link.remove()
}

export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

async function downloadBinary(
  path: string,
  fallbackName: string,
  verify?: (headers: Headers) => void,
): Promise<{ headers: Headers; blob: Blob; filename: string }> {
  const { blob, filename, headers } = await fetchBinary(path)
  verify?.(headers)
  const name = filename ?? fallbackName
  saveBlob(blob, name)
  /*
   * `saveBlob` revokes its own object URL, but the BLOB is handed back: it is
   * the bytes the server just rendered, and re-rendering them for a Preview
   * or a second Export click seconds later is a wasted build the person
   * watches a progress bar for. Nothing is retained here -- the caller holds
   * it or lets it go.
   */
  return { headers, blob, filename: name }
}

/**
 * What the PDF carries. The .xlsx is always the worksheet alone.
 * `worksheet` = inventory only (today's PDF) · `photos` = captioned photo
 * pages only · `packet` = the inventory, then the photo pages.
 */
export type PdfContents = 'worksheet' | 'photos' | 'packet'
export type PhotosPerPage = 1 | 2 | 4 | 6

export type ExportOptions = {
  /** PDF only. */
  contents?: PdfContents
  /** PDF with photos only (`photos` or `packet`). */
  photosPerPage?: PhotosPerPage
  /**
   * `?preview=true` — the IDENTICAL document with NO side effects: no
   * `exported_at`, so no move of the derived claim status. Without it a
   * Preview button FILES the claim, and the stamp is first-write-wins and
   * cannot be undone.
   */
  preview?: boolean
  /**
   * PDF only. `?letterhead=false` builds the SAME document without the firm's
   * band -- a per-export choice, deliberately not a stored setting: the same
   * claim goes to a client one day and to a carrier the next, and a setting
   * would mean remembering to flip it back (owner, via backend 0058). The
   * .xlsx never carries one either way.
   */
  letterhead?: boolean
  /**
   * Line order (backend bd981ec). `line` (the server default) = worksheet
   * order 0001, 0002, …; `room` = grouped by room. Each line prints its own
   * number either way, so the client never renumbers. Sent only for `room`.
   */
  sort?: ExportSort
  /**
   * PDF only. `?pricing=false` prints the SAME inventory with every per-line
   * money column blank -- Unit Cost, Extended Cost, Sales Tax, RCV + Tax,
   * % and $ Depreciation, ACV and the Source Link, which is a price one click
   * away. The TOTALS block stays whole, all five figures (owner, 2026-12-17,
   * chosen over a single "final amount"): the copy states what the inventory
   * is worth and withholds only the itemisation, which is what makes it worth
   * sending ahead of payment.
   *
   * It does NOT stamp `exported_at` -- a good-faith copy is not the Proof of
   * Loss -- so no copy on this path may say it files the claim.
   */
  pricing?: boolean
}

export type ExportSort = 'line' | 'room'

/**
 * A background export (POST /v1/claims/{id}/export/jobs, backend bd981ec).
 * Every PDF with photos goes this way: one document at any photo count, built
 * off the request so it cannot outrun the gateway (the old synchronous route
 * refused past 500 photos).
 */
export type ExportJobStatus = 'queued' | 'building' | 'done' | 'failed' | 'expired'
export type ExportJob = {
  job_id: string
  status: ExportJobStatus
  photos_total: number | null
  photos_done: number | null
  filename: string | null
  size_bytes: number | null
  error_code: string | null
  error: string | null
  created_at: string
  finished_at: string | null
  expires_at: string | null
  /** Signed, ~1 hour, minted fresh on every GET. Null until done; null once expired. */
  download_url: string | null
  download_url_expires_at: string | null
  format?: 'pdf' | 'xlsx'
  contents?: PdfContents
  preview?: boolean
  /**
   * The rest of the request the job was built from. Returned by the server
   * (FRONTEND.md: "the request's format / contents / photos_per_page / sort /
   * letterhead / preview / pricing") and needed here to tell whether a
   * finished job is already the document a new click would ask for.
   */
  photos_per_page?: number
  sort?: ExportSort
  letterhead?: boolean
  /** Ask 49. `true` on every job built before the parameter existed. */
  pricing?: boolean
  /** The live share link (backend 9729403), or null when off / file expired. */
  share_link?: ExportLink | null
}

/**
 * A share link to a finished, non-preview export (BACKEND-PROMPTS 29): one
 * URL an adjuster pastes to the carrier's adjuster, no account needed. It
 * lives exactly as long as the file (7 days) and each open re-signs the
 * download. `downloads` counts opens, so a link previewer (Outlook safe
 * links, a Slack unfurl) can add to it.
 */
export type ExportLink = {
  url: string
  expires_at: string
  created_at: string
  downloads: number
  /**
   * POST only (never on the job GET/list): the signed-in adjuster's own
   * address when a NEW link (201) was emailed to them to forward; null when
   * nothing was sent -- an existing link (200), no email on the account, or
   * a failed send. The link works either way.
   */
  emailed_to?: string | null
}

const linkPath = (claimId: string, jobId: string) =>
  `/v1/claims/${encodeURIComponent(claimId)}/export/jobs/${encodeURIComponent(jobId)}/link`

/** 201 the first time, then 200 with the SAME link: double-click safe. */
export function createExportLink(claimId: string, jobId: string): Promise<ExportLink> {
  return api.post<ExportLink>(linkPath(claimId, jobId))
}

/** 204. The old URL is dead for good; a later create issues a new one. */
export function deleteExportLink(claimId: string, jobId: string): Promise<void> {
  return api.delete<void>(linkPath(claimId, jobId))
}

export const EXPORT_JOB_TERMINAL: ExportJobStatus[] = ['done', 'failed', 'expired']

/** Strict body server-side: an unknown field is a 422, so send only what it declares. */
export function startExportJob(
  claimId: string,
  body: {
    format: 'pdf'
    contents: PdfContents
    photos_per_page: PhotosPerPage
    letterhead: boolean
    sort: ExportSort
    preview: boolean
    /** Ask 49. The job view echoes it, and reads `true` for older jobs. */
    pricing?: boolean
  },
): Promise<ExportJob> {
  return api.post<ExportJob>(`/v1/claims/${encodeURIComponent(claimId)}/export/jobs`, { json: body })
}

export function getExportJob(claimId: string, jobId: string): Promise<ExportJob> {
  return api.get<ExportJob>(
    `/v1/claims/${encodeURIComponent(claimId)}/export/jobs/${encodeURIComponent(jobId)}`,
  )
}

/** The 10 newest, so a reload can pick up a build that is still running. */
export function listExportJobs(claimId: string): Promise<{ jobs: ExportJob[] }> {
  return api.get<{ jobs: ExportJob[] }>(`/v1/claims/${encodeURIComponent(claimId)}/export/jobs`)
}

/** What the server says it actually built, from the response headers. */
export type ExportResult = {
  /** `X-Export-Contents`: worksheet | photos | packet. Null if not exposed. */
  contents: string | null
  /** `X-Export-Photos`: photo cells printed. 0 on a packet = no linked photos. */
  photos: number | null
  /**
   * `X-Export-Pricing`: `on` | `off` -- what the file ACTUALLY carries, which
   * is the only trustworthy answer, since a misspelt or dropped param comes
   * back `on`. Null = the header could not be read at all.
   */
  pricing: string | null
  /**
   * THE FILE THAT WAS JUST SAVED, kept so Preview can open it instead of
   * asking the server to render the identical document a second time.
   *
   * The caller decides whether to hold it; nothing here keeps a reference, so
   * dropping the result frees it. See ExportPage's `directDone`, which also
   * carries the revision it was built at so an edited claim never re-opens a
   * stale file.
   */
  blob: Blob
  /** The name it was saved under, so a re-save uses the same one. */
  filename: string
}

/**
 * The Proof of Loss. STAMPS `exported_at` -- never call it for a preview.
 *
 * `contents` / `photos_per_page` are sent ONLY for a PDF with photos
 * (backend 3c193aa: `packet`; `photos` is the pending addendum). FastAPI drops
 * an undeclared param silently, so callers verify against X-Export-Contents
 * rather than trusting the query string (FRONTEND.md "Photo packet").
 */
/**
 * Open a finished export in the browser instead of saving it.
 *
 * A PREVIEW IS A LOOK, and this one downloaded. Owner, 2026-12-03: *"it
 * started to open the browser stopped and then downloaded it."* That is
 * exactly what a tab does when it lands on a response marked
 * `Content-Disposition: attachment` -- it opens, reads the header, closes
 * itself and saves the file. Our export route marks every format attachment
 * (services/preferences.py), and the job card's "Open preview" was a plain
 * <a href> pointing at that URL.
 *
 * A blob URL has no Content-Disposition -- only the blob's own MIME type --
 * so fetching the bytes and handing the tab a `application/pdf` blob renders
 * it in the viewer, which is what the direct (non-job) preview has always
 * done. The type is forced rather than inherited: storage that answers
 * `application/octet-stream` would download again, and the caller already
 * knows this is a PDF.
 *
 * THE TAB IS OPENED BY THE CALLER, synchronously inside the click -- a
 * pop-up blocker only allows `window.open` during the gesture, and the
 * gesture is gone by the time the bytes arrive.
 *
 * FALLS BACK TO NAVIGATING. The signed URL is on a storage host, so a
 * missing CORS header fails the fetch; rather than leave the adjuster with a
 * blank tab, we point it at the original URL and they get today's behaviour.
 * Worst case is no worse than before.
 */
export async function showPdfInTab(tab: Window | null, url: string): Promise<void> {
  if (!tab) throw new Error('Your browser blocked the new tab. Allow pop-ups for kevin.co.')
  try {
    tab.document.body.style.cssText = 'font:14px system-ui,sans-serif;color:#555;padding:32px'
    tab.document.body.textContent = 'Opening the preview…'
  } catch {
    /* already navigated, or blocked mid-write */
  }
  let blob: Blob
  try {
    const response = await fetch(url)
    if (!response.ok) throw new Error(String(response.status))
    blob = await response.blob()
  } catch {
    if (!tab.closed) tab.location.href = url
    return
  }
  showPdfBlobInTab(tab, blob)
}

/**
 * Point an already-open tab at a PDF we are holding in memory.
 *
 * Used both by `showPdfInTab` (after it fetches a signed link) and by the
 * export page's reuse path, which opens the very file the last download
 * saved rather than asking the server to render it again.
 *
 * The tab must be opened SYNCHRONOUSLY in the click handler -- a
 * `window.open` after an await is a pop-up the browser blocks.
 */
export function showPdfBlobInTab(tab: Window | null, blob: Blob): void {
  if (!tab) throw new Error('Your browser blocked the new tab. Allow pop-ups for kevin.co.')
  const pdf = blob.type === 'application/pdf' ? blob : new Blob([blob], { type: 'application/pdf' })
  const objectUrl = URL.createObjectURL(pdf)
  if (tab.closed) {
    URL.revokeObjectURL(objectUrl)
    return
  }
  tab.location.href = objectUrl
  // Long enough for a reload or a Save from the viewer's own toolbar.
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 10 * 60_000)
}

/**
 * The three things an adjuster can download (owner, 2026-12-03).
 *
 * `xlsx` is KEVIN'S OWN worksheet and always was -- the menu used to label it
 * "XactContents Template", which it is not: it is our layout, with our
 * columns, which XactContents happens to accept. `xactcontents` is the new
 * one: Xactimate's own .xlsm template with our values written into it.
 */
export type ExportFormat = 'xlsx' | 'xactcontents' | 'pdf'

/**
 * THE ONE CHECK THAT FAILS CLOSED, and deliberately so.
 *
 * Everywhere else a missing echo is read as "no information" and passed over
 * in silence, because a false alarm under every preview is worse than saying
 * nothing (see `printExport`). Here the question is not whether to show a
 * warning -- it is whether to put a file in someone's downloads folder that
 * they intend to send a client, believing it carries no prices. Two ways that
 * goes wrong and only one of them is recoverable: refusing a good file costs a
 * second click, and saving a priced one costs the whole reason the toggle
 * exists. `on` is what a misspelt or dropped param returns, and null means the
 * header could not be read -- neither is a confirmation, so neither saves.
 */
function assertPricingWithheld(headers: Headers): void {
  const echo = headers.get('X-Export-Pricing')
  if (echo === 'off') return
  throw new Error(
    echo === null
      ? 'The server did not confirm that pricing was withheld, so nothing was saved. Nothing is wrong with the claim — try again, and tell us if it keeps happening.'
      : 'The server built this PDF WITH pricing, so nothing was saved. Try again rather than sending the file you may already have.',
  )
}

export async function downloadExport(
  claimId: string,
  format: ExportFormat = 'xlsx',
  options: ExportOptions = {},
): Promise<ExportResult> {
  const qs = new URLSearchParams({ format })
  if (format === 'pdf' && options.contents && options.contents !== 'worksheet') {
    qs.set('contents', options.contents)
    qs.set('photos_per_page', String(options.photosPerPage ?? 2))
  }
  if (format === 'pdf' && options.letterhead === false) qs.set('letterhead', 'false')
  if (format === 'pdf' && options.pricing === false) qs.set('pricing', 'false')
  if (options.sort === 'room') qs.set('sort', 'room')
  /*
   * The extension is NOT the format name. `xactcontents` returns an .xlsm --
   * Xactimate's own template is macro-enabled, and we fill that file rather
   * than rebuild it, so the macros ride along (BACKEND-PROMPTS 31, and the
   * owner's ruling: "we can't erase them, thats the point of using their
   * template"). A file saved as `.xactcontents` would open in nothing.
   */
  const { headers, blob, filename } = await downloadBinary(
    `/v1/claims/${encodeURIComponent(claimId)}/export?${qs.toString()}`,
    format === 'xactcontents'
      ? `${claimId}-xactcontents.xlsm`
      : `${claimId}-inventory.${format}`,
    options.pricing === false ? assertPricingWithheld : undefined,
  )
  const photos = headers.get('X-Export-Photos')
  return {
    contents: headers.get('X-Export-Contents'),
    photos: photos === null || photos === '' ? null : Number(photos),
    pricing: headers.get('X-Export-Pricing'),
    blob,
    filename,
  }
}

/**
 * "Print": open the inventory PDF in a new browser tab.
 *
 * The browser's PDF viewer carries its own print and save buttons, which is how
 * Xactimate does it -- the adjuster sees the document first, then prints. This
 * used to print from a hidden iframe, which jumped straight to the operating
 * system's print dialog without ever showing the PDF.
 *
 * STAMPS `exported_at` on a claim's first export unless `options.preview` is
 * set, which is the whole difference between Print (the document goes out)
 * and Preview (a look before it does). The response echoes
 * `X-Export-Preview`, because a mistyped query param is dropped by the
 * framework without a word and no server-side check can catch that -- so the
 * caller is told what actually happened rather than what it asked for.
 *
 * That echo is NULL when the browser cannot read it, which today is always:
 * CORS hides a response header unless the server lists it in
 * `Access-Control-Expose-Headers`, and X-Export-Preview is not on that list
 * (X-Export-Contents and X-Request-ID are). Verified 2026-09-27 against the
 * live API; asked of the backend. Null therefore means "no information", NOT
 * "it stamped" -- reading it as false would put a false alarm under every
 * preview, which is worse than saying nothing.
 *
 * MUST be called synchronously from the click. The tab is opened BEFORE the
 * fetch because pop-up blockers only allow a window.open inside the user's
 * gesture, and the gesture is gone by the time the PDF arrives. The blank tab
 * says what it is waiting for, then navigates to the PDF's blob URL.
 * The API needs a bearer token, so the tab cannot simply load the API URL.
 */
export async function printExport(
  claimId: string,
  options: ExportOptions = {},
): Promise<{ previewed: boolean | null }> {
  const tab = window.open('', '_blank')
  /*
   * A CLOCK IN THE WAITING TAB.
   *
   * The server renders this, and on a long claim that is a wait -- during
   * which a static "Preparing the inventory PDF…" is indistinguishable from
   * a tab that has died. Same complaint the staging screen earned: no
   * movement reads as no progress.
   *
   * ⛔ THIS IS NO LONGER THE PHOTO PATH. Since 0b6f3bc every export that
   * includes photos goes through the background-job route, which has a real
   * progress bar from `photos_done / photos_total`. What is left here is the
   * worksheet-only PDF and the .xlsx -- still worth a clock on a thousand
   * lines, but no longer the multi-minute case, which is why the copy below
   * stopped mentioning photo packets.
   *
   * Everything here is best-effort. The tab is about:blank and same-origin so
   * it is writable, but the person can close it, navigate it, or the browser
   * can discard it -- every touch is wrapped, and none of it may affect
   * whether the download itself succeeds.
   */
  const startedAt = Date.now()
  let ticker: number | undefined
  if (tab) {
    try {
      tab.opener = null
      tab.document.title = 'Preparing PDF…'
      tab.document.body.style.cssText = 'font:14px system-ui,sans-serif;color:#555;padding:32px'
      const line = tab.document.createElement('div')
      line.textContent = 'Preparing the inventory PDF…'
      const sub = tab.document.createElement('div')
      sub.style.cssText = 'margin-top:8px;font-size:12px;color:#888'
      sub.textContent = 'A long inventory can take a moment to build.'
      const clock = tab.document.createElement('div')
      clock.style.cssText =
        'margin-top:14px;font:12px ui-monospace,SFMono-Regular,Menlo,monospace;color:#888'
      clock.textContent = '0s'
      tab.document.body.append(line, sub, clock)
      ticker = window.setInterval(() => {
        try {
          if (!tab || tab.closed) return
          const secs = Math.floor((Date.now() - startedAt) / 1000)
          clock.textContent = secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m ${secs % 60}s`
        } catch {
          /* the tab navigated away from about:blank -- nothing to update */
        }
      }, 1000)
    } catch {
      /* popup blocked mid-write, or the tab was closed immediately */
    }
  }
  const stopTicker = () => {
    if (ticker !== undefined) window.clearInterval(ticker)
  }
  let blob: Blob
  let headers: Headers
  try {
    const qs = new URLSearchParams({ format: 'pdf' })
    // Same options as the download, so the preview is the document that saves.
    if (options.contents && options.contents !== 'worksheet') {
      qs.set('contents', options.contents)
      qs.set('photos_per_page', String(options.photosPerPage ?? 2))
    }
    if (options.preview) qs.set('preview', 'true')
    if (options.letterhead === false) qs.set('letterhead', 'false')
    if (options.pricing === false) qs.set('pricing', 'false')
    if (options.sort === 'room') qs.set('sort', 'room')
    ;({ blob, headers } = await fetchBinary(
      `/v1/claims/${encodeURIComponent(claimId)}/export?${qs.toString()}`,
    ))
  } catch (error) {
    stopTicker()
    tab?.close()
    throw error
  }
  stopTicker()
  /* The viewer has its own Save button, so a preview reaches the same place a
     download does -- it gets the same refusal rather than a warning. */
  if (options.pricing === false) {
    try {
      assertPricingWithheld(headers)
    } catch (error) {
      tab?.close()
      throw error
    }
  }
  const url = URL.createObjectURL(blob)
  if (tab && !tab.closed) {
    tab.location.href = url
  } else if (!window.open(url, '_blank')) {
    URL.revokeObjectURL(url)
    throw new Error('Your browser blocked the new tab. Allow pop-ups for kevin.co and try again.')
  }
  // The viewer reads the blob when it loads; keep it alive long enough for a
  // reload or a Save from the viewer, then let it go.
  window.setTimeout(() => URL.revokeObjectURL(url), 10 * 60_000)
  const echo = headers.get('X-Export-Preview')
  return { previewed: echo === null ? null : echo === 'true' }
}

/**
 * The Depreciation Recovery Request -- a DIFFERENT document, not a variant.
 *
 * Does NOT stamp `exported_at`: that marker means the Proof of Loss went out
 * and drives the claim's derived status, so this one is safe to call again and
 * again as receipts arrive. `409` when no line carries a `claimed_rcv`.
 */
export function downloadRecovery(claimId: string, format: 'xlsx' | 'pdf' = 'xlsx') {
  return downloadBinary(
    `/v1/claims/${encodeURIComponent(claimId)}/holdback-export?format=${format}`,
    `${claimId}-recovery-request.${format}`,
  )
}
