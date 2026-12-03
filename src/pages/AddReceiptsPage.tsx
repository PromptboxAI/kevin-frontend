import { useEffect, useMemo, useRef, useState } from 'react'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useParams } from 'react-router-dom'
import AppHeader from '../components/AppHeader'
import ClaimMissing from '../components/ClaimMissing'
import { I, Icon } from '../components/Icon'
import { ApiError, api, retryUnlessMissing } from '../lib/api'
import { fmtInt } from '../lib/format'
import { getReceiptBatch, uploadReceipts } from '../lib/receipts'
import {
  RECEIPTS_ACCEPT,
  fmtReceiptDate,
  keepReceiptFiles,
  looksLikeFolder,
  progressLine,
  receiptRejectText,
  receiptStatusText,
  splitRejections,
  sumBatches,
  type ReceiptProgress,
  type ReceiptRejection,
} from '../lib/receipt-rules'
import { RECEIPT_IN_ZIP, expandZip, type ZipProgress } from '../lib/zip'
import type { ClaimSummary } from '../lib/types'

const H1: React.CSSProperties = {
  fontFamily: 'var(--k-font-display)',
  fontWeight: 400,
  fontSize: 38,
  letterSpacing: '-0.025em',
  margin: 0,
  lineHeight: 1.1,
}

const MONO: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
  fontSize: 12.5,
  fontFamily: 'var(--k-font-mono)',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

/**
 * Purchase receipts → line items (FRONTEND.md §5e).
 *
 * For a total loss where the items are gone: each item on the insured's
 * receipts becomes a worksheet line -- printed description, regular unit price,
 * age from the purchase date. Nothing is searched, there is no Source Link,
 * and receipt lines never count toward the plan.
 *
 * A separate path from photo upload on purpose: a receipt is not evidence of
 * an item to identify, it IS the line, so it skips staging entirely.
 */
export default function AddReceiptsPage() {
  const { claimId = '' } = useParams()
  const queryClient = useQueryClient()
  const fileRef = useRef<HTMLInputElement>(null)

  const claim = useQuery({
    queryKey: ['claim', claimId],
    queryFn: () => api.get<ClaimSummary>(`/v1/claims/${encodeURIComponent(claimId)}`),
    enabled: !!claimId,
    retry: retryUnlessMissing,
  })

  const [over, setOver] = useState(false)
  const [uploading, setUploading] = useState<{ sent: number; total: number } | null>(null)
  const [batchIds, setBatchIds] = useState<string[]>([])
  const [rejected, setRejected] = useState<ReceiptRejection[]>([])
  const [skipped, setSkipped] = useState<string[]>([])
  const [folders, setFolders] = useState<string[]>([])
  const [expanding, setExpanding] = useState<ZipProgress | null>(null)
  const [zipJunk, setZipJunk] = useState(0)
  const [zipError, setZipError] = useState<string | null>(null)
  const [unsent, setUnsent] = useState<File[]>([])
  const [error, setError] = useState<string | null>(null)

  const batches = useQueries({
    queries: batchIds.map((id) => ({
      queryKey: ['receipt-batch', claimId, id],
      queryFn: () => getReceiptBatch(claimId, id),
      refetchInterval: (q: { state: { data?: { finished: boolean } } }) =>
        q.state.data?.finished ? false : 3000,
      retry: retryUnlessMissing,
    })),
  })

  const totals = useMemo(
    () => sumBatches(batches.map((b) => b.data), batchIds.length),
    [batches, batchIds.length],
  )
  const receipts: ReceiptProgress[] = useMemo(
    () => batches.flatMap((b) => b.data?.receipts ?? []),
    [batches],
  )
  /*
   * "Not a receipt" is usually a WRITTEN INVENTORY, and it has its own door.
   *
   * Owner, 2026-12-03, after photographing a signed "Furniture Replacement
   * Value Statement" -- 15 custom pieces, room by room, with a replacement
   * value against each -- and dropping it here: "can we not pick up those
   * different line items and add them each as a line item? we did that on
   * homedepot receipts for past claim."
   *
   * The reader was right to decline it. A Home Depot receipt is a purchase:
   * a store, a date, a paid price. A replacement-value statement is an
   * estimate written for the claim, and reading it as a purchase would file
   * somebody's opinion of a price as a thing the insured paid.
   *
   * But "Not a receipt, nothing added" was the end of the road, and it is
   * not -- rule 24's written-import path exists for exactly this document
   * and prices it the same way a photographed item prices. So say which door.
   */
  const notReceipts = useMemo(
    () => receipts.filter((r) => r.status === 'not_a_receipt').length,
    [receipts],
  )

  const batchError = batches.find((b) => b.error)?.error

  /** When every batch has finished, the worksheet's rows are stale. Refresh once per finish. */
  const finishedKey = totals.finished && batchIds.length ? batchIds.join(',') : ''
  useEffect(() => {
    if (!finishedKey) return
    void queryClient.invalidateQueries({ queryKey: ['claim-items'] })
    void queryClient.invalidateQueries({ queryKey: ['claim-items-flat', claimId] })
    void queryClient.invalidateQueries({ queryKey: ['claim', claimId] })
  }, [finishedKey, claimId, queryClient])

  /**
   * A .zip is read HERE, not posted.
   *
   * Sequentially, one archive at a time -- a ZipReader holds a file position
   * and concurrent reads corrupt the stream (see lib/zip.ts). What comes out
   * joins the loose files and chunks like any other receipt, so a zip of 400
   * scans works where posting it whole hit the route's 100-per-request cap.
   */
  const take = async (picked: File[]) => {
    const zips = picked.filter((f) => /\.zip$/i.test(f.name))
    let fromZips: File[] = []

    if (zips.length) {
      setZipError(null)
      for (const z of zips) {
        try {
          const { files, junk } = await expandZip(z, setExpanding, RECEIPT_IN_ZIP)
          fromZips = [...fromZips, ...files]
          if (junk) setZipJunk((n) => n + junk)
          if (!files.length) {
            setZipError(`Nothing in ${z.name} is a receipt — no JPG, PNG, HEIC or PDF inside it.`)
          }
        } catch (e) {
          setZipError(
            `${z.name} could not be opened${e instanceof Error ? ` — ${e.message}` : ''}. If it came from email, download it again.`,
          )
        }
      }
      setExpanding(null)
    }

    const loose = picked.filter((f) => !/\.zip$/i.test(f.name))
    const { kept, skipped: off } = keepReceiptFiles([...fromZips, ...loose])
    /* A folder reads as a zero-byte nameless file; it gets its own line. */
    const dirs = off.filter(looksLikeFolder)
    if (dirs.length) setFolders((prev) => [...prev, ...dirs.map((f) => f.name)])
    const rest = off.filter((f) => !looksLikeFolder(f))
    if (rest.length) setSkipped((prev) => [...prev, ...rest.map((f) => f.name)])
    if (!kept.length) return
    setError(null)
    setUploading({ sent: 0, total: kept.length })
    try {
      const res = await uploadReceipts(claimId, kept, (sent, total) => setUploading({ sent, total }))
      setBatchIds((prev) => [...prev, ...res.batchIds])
      setRejected((prev) => [...prev, ...res.rejected])
      setUnsent(res.unsent)
      setError(res.error)
    } finally {
      setUploading(null)
    }
  }

  if (claim.error instanceof ApiError && claim.error.isMissing) {
    return <ClaimMissing claimId={claimId} />
  }

  const name = claim.data?.name || claimId
  const { duplicates, failed } = splitRejections(rejected)
  /*
   * EVERY outcome opens the panel, not just an upload.
   *
   * This listed only batches, rejections and an in-flight upload, and the
   * omission that mattered was `error`. A FAILED upload set the error, then
   * cleared `uploading` in its finally -- at which point nothing in this
   * expression was true any more, the panel unmounted, and it took the error
   * message and the "Try N again" button with it. The screen snapped back to
   * a bare dropzone, so a receipt upload that failed and one that was never
   * attempted looked exactly alike. That is what "it just won't work" was.
   *
   * The rest cover a pick the local filter emptied: a folder instead of a
   * zip, a zip holding no receipts, a file type the route cannot read.
   *
   * A silent drop is the one thing upload is never allowed to do, so this
   * errs the other way: anything that happened at all opens the panel.
   */
  const started =
    batchIds.length > 0 ||
    rejected.length > 0 ||
    uploading !== null ||
    expanding !== null ||
    error !== null ||
    unsent.length > 0 ||
    skipped.length > 0 ||
    folders.length > 0 ||
    zipJunk > 0 ||
    zipError !== null
  const worksheet = `/claims/${encodeURIComponent(claimId)}`

  return (
    <div className="k-intake">
      <AppHeader />

      <div className="k-intake-body">
        <div>
          <Link to={worksheet} className="k-crumb" title="Back to the worksheet">
            <Icon d={I.chevleft} size={13} /> Back to {name}
          </Link>
          <h1 style={{ ...H1, margin: '6px 0 6px' }}>Add receipts</h1>
          <p style={{ margin: 0, color: 'var(--k-fg-3)', fontSize: 13.5, maxWidth: 640, lineHeight: 1.55 }}>
            <strong style={{ color: 'var(--k-fg-2)' }}>Lost the items but kept the receipts?</strong>{' '}
            Upload them, and every item on each receipt becomes a line on your worksheet. Kevin uses
            the description as printed, the regular price (not a sale or coupon price), and works out
            the age from the purchase date. Anything it can’t read clearly is flagged for you to
            check. Receipt lines are free and don’t use your plan’s line items. You can add rooms
            afterward on the worksheet.
          </p>
        </div>

        <section className="k-intake-section" style={{ marginTop: 24 }}>
          <input
            ref={fileRef}
            type="file"
            multiple
            accept={RECEIPTS_ACCEPT}
            style={{ display: 'none' }}
            onChange={(e) => {
              const files = [...(e.target.files ?? [])]
              e.target.value = ''
              void take(files)
            }}
          />
          <div
            className={`k-dropzone${over ? ' k-dropzone--over' : ''}`}
            role="button"
            tabIndex={uploading ? -1 : 0}
            aria-label="Add receipts: drop them here, or press Enter to choose files"
            onClick={() => {
              if (!uploading) fileRef.current?.click()
            }}
            onKeyDown={(e) => {
              if (uploading || e.target !== e.currentTarget) return
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                fileRef.current?.click()
              }
            }}
            onDragOver={(e) => {
              if (uploading) return
              e.preventDefault()
              if (!over) setOver(true)
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false)
            }}
            onDrop={(e) => {
              e.preventDefault()
              setOver(false)
              if (!uploading) void take([...e.dataTransfer.files])
            }}
            style={uploading ? { opacity: 0.5, pointerEvents: 'none' } : undefined}
          >
            <div className="k-dropzone-inner">
              <div className="k-dropzone-icon">
                <Icon d={I.upload} size={24} />
              </div>
              <div className="k-dropzone-h">{over ? 'Let go to add them' : 'Drag receipts here'}</div>
              <div className="k-dropzone-or">or</div>
              <div className="k-dropzone-actions" onClick={(e) => e.stopPropagation()}>
                <button type="button" className="k-btn k-btn--lg" onClick={() => fileRef.current?.click()}>
                  Choose receipts
                </button>
              </div>
              <div className="k-dropzone-meta">
                JPG, PNG, HEIC or PDF, or a .zip of them · select them all at once, receipts already
                on this claim are skipped · a folder has to be zipped first
              </div>
            </div>
            <div className="k-dropzone-ghosts" />
          </div>
        </section>

        {started ? (
          <section className="k-intake-section" style={{ marginTop: 20 }}>
            <div className="k-queue">
              <div className="k-queue-hd">
                <strong style={{ fontSize: 13 }} aria-live="polite">
                  {expanding
                    ? `Reading ${expanding.name}: ${expanding.read} of ${expanding.total}`
                    : uploading
                    ? `Uploading receipts: ${uploading.sent} of ${uploading.total}`
                    : batchIds.length
                      ? totals.total
                        ? progressLine(totals)
                        : 'Reading receipts…'
                      : /* No batch came back. Say which of the two it was --
                           "Nothing new to read" over a red failure panel read
                           as though the upload had been fine and the receipts
                           were simply already on the claim. */
                        error || zipError
                        ? 'Nothing was uploaded'
                        : 'Nothing new to read'}
                </strong>
                {expanding || uploading || (batchIds.length && !totals.finished) ? (
                  <div className={`k-progress${totals.total || uploading || expanding ? '' : ' k-progress--busy'}`} style={{ width: 220 }}>
                    <div
                      className="k-progress-bar k-progress-bar--live"
                      style={{
                        width: expanding
                          ? `${Math.round((expanding.read / Math.max(1, expanding.total)) * 100)}%`
                          : uploading
                          ? `${Math.round((uploading.sent / Math.max(1, uploading.total)) * 100)}%`
                          : totals.total
                            ? `${Math.round((totals.done / totals.total) * 100)}%`
                            : undefined,
                      }}
                    />
                  </div>
                ) : null}
              </div>

              {failed.length ? (
                <div className="k-reject">
                  <div className="k-reject-hd">
                    <Icon d={I.warn} size={14} />
                    <span className="k-reject-t">
                      {failed.length} {failed.length === 1 ? 'file' : 'files'} could not be uploaded
                    </span>
                  </div>
                  {failed.map((r, i) => (
                    <div key={`${r.filename}:${i}`} className="k-reject-row">
                      <span className="k-reject-file">{r.filename}</span>
                      <span className="k-reject-why">{receiptRejectText(r)}</span>
                    </div>
                  ))}
                  <div className="k-reject-ft">
                    Nothing was added from these. Fix or re-export them as PDF or photos and add them again.
                  </div>
                </div>
              ) : null}

              {error ? (
                <div className="k-reject">
                  <div className="k-reject-hd">
                    <Icon d={I.warn} size={14} />
                    <span className="k-reject-t">{error}</span>
                    <div style={{ flex: 1 }} />
                    {unsent.length && !uploading ? (
                      <button
                        type="button"
                        className="k-btn k-btn--sm k-btn--ghost"
                        onClick={() => void take(unsent)}
                      >
                        Try {unsent.length} again
                      </button>
                    ) : null}
                  </div>
                  <div className="k-reject-ft">
                    Sending them again is safe — a receipt already on the claim is skipped, never doubled.
                  </div>
                </div>
              ) : null}

              {batchError ? (
                <div className="k-skipline">
                  <Icon d={I.info} size={13} />
                  <span>
                    Couldn’t check progress just now
                    {batchError instanceof ApiError ? ` (HTTP ${batchError.status})` : ''}. Reading
                    carries on on the server; this page tries again.
                  </span>
                </div>
              ) : null}

              {duplicates.length ? (
                <div className="k-skipline">
                  <Icon d={I.info} size={13} />
                  <span>
                    {duplicates.length} {duplicates.length === 1 ? 'receipt' : 'receipts'} already on
                    this claim, skipped —{' '}
                    <span style={{ fontFamily: 'var(--k-font-mono)' }}>
                      {duplicates.map((d) => d.filename).join(', ')}
                    </span>
                    . Sending one again never doubles lines.
                  </span>
                </div>
              ) : null}

              {zipError ? (
                <div className="k-reject">
                  <div className="k-reject-hd">
                    <Icon d={I.warn} size={14} />
                    <span className="k-reject-t">{zipError}</span>
                  </div>
                  <div className="k-reject-ft">
                    A .zip is opened here in your browser, so nothing was sent.
                  </div>
                </div>
              ) : null}

              {folders.length ? (
                <div className="k-skipline">
                  <Icon d={I.info} size={13} />
                  <span>
                    {folders.length === 1 ? 'That looks like a folder' : 'Those look like folders'} —{' '}
                    <span style={{ fontFamily: 'var(--k-font-mono)' }}>{folders.join(', ')}</span>.
                    A folder can’t be dropped whole: open it and select the receipts inside, or zip
                    it and drop the .zip.
                  </span>
                </div>
              ) : null}

              {skipped.length ? (
                <div className="k-skipline">
                  <Icon d={I.info} size={13} />
                  <span>
                    {skipped.length} {skipped.length === 1 ? 'file' : 'files'} not sent — not a JPG,
                    PNG, HEIC, PDF or .zip:{' '}
                    <span style={{ fontFamily: 'var(--k-font-mono)' }}>{skipped.join(', ')}</span>
                  </span>
                </div>
              ) : null}

              {zipJunk ? (
                <div className="k-skipline">
                  <Icon d={I.info} size={13} />
                  <span>
                    {zipJunk} {zipJunk === 1 ? 'file' : 'files'} inside the .zip skipped — not a
                    receipt, or OS junk the archive carried along.
                  </span>
                </div>
              ) : null}

              {notReceipts > 0 && totals.finished ? (
                <div className="k-skipline">
                  <Icon d={I.info} size={13} />
                  <span>
                    {notReceipts === 1 ? 'One file is' : `${fmtInt(notReceipts)} files are`} not a
                    purchase receipt. If it is a written inventory, an appraisal or a
                    replacement-value statement — a list of items with a value against each —
                    bring it in through{' '}
                    <Link className="k-link" to={`/claims/${encodeURIComponent(claimId)}/import`}>
                      Import a written inventory
                    </Link>
                    , which reads every row as its own line item. It takes a PDF, CSV or
                    spreadsheet, so photograph-to-PDF the pages first.
                  </span>
                </div>
              ) : null}

              {receipts.length ? (
                <div className="k-queue-list" style={{ maxHeight: 420 }}>
                  {receipts.map((r, i) => (
                    <ReceiptRow
                      key={`${r.filename}:${i}`}
                      receipt={r}
                      onReupload={() => fileRef.current?.click()}
                    />
                  ))}
                </div>
              ) : null}
            </div>

            {/*
              * THE SAME BAR THE PHOTO UPLOAD USES, for the same reason.
              *
              * This was a bare "Open worksheet" link with a sentence beside
              * it, while Add photos ends on a sticky bar that counts what it
              * has ("86 photos ready") and puts the next step on the right.
              * Two upload screens in the same product should finish the same
              * way -- owner, 2026-12-03: "lets maintain consistency through
              * different upload experiences".
              *
              * The headline counts RECEIPTS because that is what the adjuster
              * handed over; the line under it counts LINES, because that is
              * what they got. Those numbers differ on every multi-item
              * receipt and conflating them would hide the gap.
              */}
            {batchIds.length ? (
              <div className="k-intake-stickybar">
                <div className="k-intake-stickybar-in">
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--k-fg)' }}>
                      {!totals.finished
                        ? `Reading receipts: ${fmtInt(totals.done)} of ${fmtInt(totals.total)}`
                        : totals.lines === 0
                          ? 'No lines were added'
                          : `${fmtInt(totals.total)} ${totals.total === 1 ? 'receipt' : 'receipts'} read`}
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--k-fg-4)', marginTop: 2 }}>
                      {totals.lines === 0 && totals.finished
                        ? totals.failed
                          ? `${fmtInt(totals.failed)} couldn’t be read — check them above`
                          : 'Nothing on these could be read as a purchase'
                        : [
                            `${fmtInt(totals.lines)} ${totals.lines === 1 ? 'line' : 'lines'} on the worksheet`,
                            totals.flagged ? `${fmtInt(totals.flagged)} need review` : '',
                            totals.failed ? `${fmtInt(totals.failed)} couldn’t be read` : '',
                            !totals.finished ? 'you can leave this page — reading carries on' : '',
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                    </div>
                  </div>
                  <div style={{ flex: 1 }} />
                  <Link className="k-btn k-btn--lg" to={worksheet}>
                    Go to worksheet →
                  </Link>
                </div>
              </div>
            ) : null}
          </section>
        ) : null}
      </div>
    </div>
  )
}

function ReceiptRow({ receipt: r, onReupload }: { receipt: ReceiptProgress; onReupload: () => void }) {
  const where = [r.store, r.date_readable === false ? null : fmtReceiptDate(r.purchase_date)]
    .filter(Boolean)
    .join(' · ')
  const reading = !r.status
  const failed = r.status === 'failed'
  return (
    <div className="k-queue-row">
      {reading ? (
        <span className="k-spinner" aria-hidden="true" />
      ) : r.status === 'read' ? (
        <span style={{ color: 'var(--k-ok)', width: 14, textAlign: 'center' }} aria-hidden="true">
          <Icon d={I.check} size={14} />
        </span>
      ) : failed ? (
        <span style={{ color: 'var(--k-danger)' }} aria-hidden="true">
          <Icon d={I.warn} size={14} />
        </span>
      ) : (
        <span style={{ color: 'var(--k-fg-4)', width: 14, textAlign: 'center' }} aria-hidden="true">–</span>
      )}
      <span style={{ ...MONO, color: 'var(--k-fg-2)' }} title={r.filename}>
        {r.filename}
      </span>
      {where && !failed ? (
        <span style={{ fontSize: 12, color: 'var(--k-fg-3)', whiteSpace: 'nowrap' }}>{where}</span>
      ) : null}
      <span
        style={{
          fontSize: 12,
          textAlign: 'right',
          color: failed ? 'var(--k-danger)' : reading || r.status === 'not_a_receipt' ? 'var(--k-fg-4)' : 'var(--k-fg-2)',
        }}
      >
        {receiptStatusText(r)}
      </span>
      {failed ? (
        <button type="button" className="k-btn k-btn--sm k-btn--ghost" onClick={onReupload}>
          Re-upload
        </button>
      ) : null}
    </div>
  )
}
