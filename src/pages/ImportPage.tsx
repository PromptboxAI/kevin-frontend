import { useMemo, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, useParams } from 'react-router-dom'
import Alert from '../components/Alert'
import AppHeader from '../components/AppHeader'
import Badge from '../components/Badge'
import { I, Icon } from '../components/Icon'
import { ApiError } from '../lib/api'
import { fmtInt, fmtUSD } from '../lib/format'
import { deleteItems } from '../lib/mutations'
import {
  IMAGE_PARSE_MAX,
  PARSE_ACCEPT,
  importItems,
  parseInventory,
  previewImport,
} from '../lib/import'
import type { ParseResponse, PreviewResponse } from '../lib/import'
import {
  MAPPABLE,
  blankRowIndexes,
  checkSourceLinks,
  confirmSpend,
  guardImport,
  hasFilePrice,
  IMPORT_CHUNK,
  initialSelection,
  planImportPasses,
  toBulkRow,
  truncationWarning,
} from '../lib/import-rules'
import type { BulkRow, MappableField } from '../lib/import-rules'

/**
 * Written inventories import WITHOUT photographs.
 *
 * A total-loss list arrives as a PDF, CSV or XLSX, and a described item prices
 * exactly like a photographed one -- just without brand/model precision. This
 * is NOT staging: staging turns photos into items via cluster -> review ->
 * promote, and a written row already IS a line item.
 *
 * parse -> map -> preview -> import, and THE FIRST THREE CREATE NOTHING.
 */

const STEPS = ['Choose the file', 'Map the columns', 'Preview', 'Import'] as const
type Step = 0 | 1 | 2 | 3

const FIELD_LABEL: Record<MappableField, string> = {
  description: 'Description',
  room: 'Room / area',
  quantity: 'Qty',
  category: 'Content class',
  make_mfr: 'Make',
  model_number: 'Model #',
  age_years: 'Age (yrs)',
  rcv: 'Unit cost',
  manual_source_url: 'Source link',
}

/**
 * The backend has not shipped prices-on-import yet (BACKEND-PROMPTS 28) when a
 * 422 names one of these fields: the request model forbids unknown keys. Say
 * that in words, rather than print a validation error the adjuster cannot act on.
 */
const priceFieldRefused = (error: unknown): boolean =>
  error instanceof ApiError &&
  error.status === 422 &&
  /(rcv|manual_source_url)/.test(error.message422)

const PRICE_REFUSED =
  'Kevin can’t take prices from a file yet. Set Unit cost and Source link to “—” to import these rows, then type the prices on the worksheet.'

export default function ImportPage() {
  const { claimId = '' } = useParams()
  const queryClient = useQueryClient()
  const fileRef = useRef<HTMLInputElement>(null)

  const [step, setStep] = useState<Step>(0)
  const [parsed, setParsed] = useState<ParseResponse | null>(null)
  const [mapping, setMapping] = useState<Partial<Record<MappableField, number>>>({})
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [preview, setPreview] = useState<PreviewResponse | null>(null)
  const [price, setPrice] = useState(true)
  const [notice, setNotice] = useState<string | null>(null)
  const [over, setOver] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number; created: number } | null>(
    null,
  )

  /*
   * THE FILE'S COLUMNS, widest row wins. A ragged CSV (a short heading row,
   * a trailing comma) would otherwise lose its last columns from the mapper
   * while `toBulkRow` still reads them by index.
   */
  const columnLabels = useMemo(() => {
    if (!parsed) return [] as string[]
    const width = Math.max(
      parsed.headers.length,
      ...parsed.rows.slice(0, 200).map((r) => r.cells.length),
      0,
    )
    return Array.from(
      { length: width },
      (_, i) => parsed.headers[i]?.trim() || `Column ${i + 1}`,
    )
  }, [parsed])

  /*
   * THE PARSER ALWAYS TAKES ROW 1 AS THE HEADER, and says nothing when there
   * wasn't one. Measured on prod 2026-12-03: a two-line headerless CSV came
   * back `row_count: 1` with the first item sitting in `headers`. On a
   * 697-row total-loss list that is ONE REAL ITEM GONE, with nothing on
   * screen to notice -- the worst shape a bug can take on an inventory, and
   * the reason it is worth saying loudly rather than tidying away.
   *
   * A header row carries labels. It does not carry prices, quantities or
   * links, so one cell that is plainly a VALUE is enough to call it: a
   * bare number, a money figure, a percentage, or a URL. Labels like
   * "2024 cost" or "Qty" have letters in them and do not trip it.
   *
   * This only warns. Recovering the row would mean the frontend inventing a
   * line the server never parsed, and it is the adjuster's list (rule 24d).
   */
  const headerIsData = useMemo(() => {
    // Settled by the server once it ships the flag: `false` means it saw the
    // headerless file and kept every row, so there is nothing to warn about.
    if (parsed?.header_row !== undefined) return false
    const cells = parsed?.headers ?? []
    return cells.some((c) => {
      const v = c.trim()
      if (!v) return false
      return /^https?:\/\//i.test(v) || /^\$?[\d,]+(\.\d+)?%?$/.test(v)
    })
  }, [parsed])

  /** Which field this column currently becomes, if any. */
  const fieldAt = (col: number): MappableField | undefined =>
    MAPPABLE.find((f) => mapping[f] === col)

  /*
   * ONE FIELD, ONE COLUMN. `mapping` is field -> column, so assigning a field
   * here takes it off whatever column held it; clearing this column frees the
   * field it held. Two columns claiming Description would otherwise both look
   * set while only one of them searched.
   */
  const setColumnField = (col: number, field: MappableField | '') =>
    setMapping((m) => {
      const next: Partial<Record<MappableField, number>> = { ...m }
      for (const f of MAPPABLE) if (next[f] === col) delete next[f]
      if (field) next[field] = col
      return next
    })

  const fail = (label: string) => (error: unknown) =>
    setNotice(
      priceFieldRefused(error)
        ? PRICE_REFUSED
        : error instanceof ApiError
        ? `${label} — HTTP ${error.status}: ${error.message422}`
        : `${label}.`,
    )

  const doParse = useMutation({
    mutationFn: (files: File[]) => parseInventory(claimId, files),
    onSuccess: (result) => {
      setParsed(result)
      // Partial by design -- the step still shows so the guess is visible and
      // correctable rather than silent.
      setMapping(result.suggested_mapping as Partial<Record<MappableField, number>>)
      setSelected(initialSelection(result.rows))
      setNotice(null)
      setStep(1)
    },
    /* The local guards in parseInventory throw a plain Error with a usable
       sentence; `fail` prints a bare one unchanged, so they survive. */
    onError: fail('Could not read that file'),
  })

  /** The rows the adjuster has kept, mapped into what the API takes. */
  const rows: BulkRow[] = useMemo(() => {
    if (!parsed) return []
    return parsed.rows.filter((r) => selected.has(r.index)).map((r) => toBulkRow(r, mapping))
  }, [parsed, mapping, selected])

  /** Rows keeping the file's price. The server's count wins once it sends one. */
  const localFilePriced = useMemo(() => rows.filter(hasFilePrice).length, [rows])
  const existingCount = parsed ? parsed.rows.filter((r) => r.existing_line != null).length : 0

  /**
   * What the import created, kept so it can be taken back.
   *
   * `…/items/bulk` answers with `item_ids`, so the ids of the rows this screen
   * just made are already in hand -- see the undo button on step 4.
   */
  const [created, setCreated] = useState<number[] | null>(null)
  /* Arms on the first click: 697 rows is too many to delete on a stray one. */
  const [undoArmed, setUndoArmed] = useState(false)

  const doPreview = useMutation({
    mutationFn: () => previewImport(claimId, rows),
    onSuccess: (result) => {
      setPreview(result)
      setNotice(null)
      setStep(2)
    },
    onError: fail('Could not check that list'),
  })

  /**
   * Chunked, and resumable from the FAILED chunk.
   *
   * The route has no idempotency key, so restarting from zero would create the
   * earlier chunks' rows a second time -- and a duplicate line is a real money
   * error.
   */
  const doImport = useMutation({
    mutationFn: async () => {
      /* Some calls are priced and some are not -- a blank row cannot ride in
         a priced request. planImportPasses carries the flag per call. */
      const chunks = planImportPasses(rows, price)
      const start = progress?.done ?? 0
      let created = progress?.created ?? 0
      let truncated = false
      const ids: number[] = []

      for (let i = start; i < chunks.length; i += 1) {
        setProgress({ done: i, total: chunks.length, created })
        const ack = await importItems(claimId, chunks[i].rows, chunks[i].price)
        created += ack.items_created
        ids.push(...ack.item_ids)
        if (ack.truncated) {
          truncated = true
          setProgress({ done: i + 1, total: chunks.length, created })
          break
        }
        setProgress({ done: i + 1, total: chunks.length, created })
      }
      return { created, truncated, ids }
    },
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ['claim-items', claimId] })
      void queryClient.invalidateQueries({ queryKey: ['claim', claimId] })
      setCreated(result.ids)
      /*
       * DELIBERATELY NO LONGER NAVIGATES (2026-12-04). It used to drop the
       * adjuster on the worksheet the moment the last chunk landed, which threw
       * away the one thing that makes an import reversible: the ids it just
       * created. A 697-row import that came in wrong then had to be undone by
       * ticking 697 checkboxes. The result step keeps them and offers Undo; the
       * worksheet is one click away.
       */
      if (result.truncated) {
        setNotice(
          `Imported ${fmtInt(result.created)} rows, then your allowance ran out. The rest are still in your file — top up and import it again to add them.`,
        )
      }
    },
    onError: (error) => {
      fail('Import stopped')(error)
      setNotice((n) => `${n ?? ''} Nothing before this point was lost — Resume picks up where it stopped.`)
    },
  })

  /**
   * Take the whole import back.
   *
   * The rows were created seconds ago and have never been exported, so the
   * numbering argument against deleting lines (rule 22b) does not apply: these
   * are the tail of the claim and nothing cites them. Hard delete, in the same
   * 500-row chunks the create used. Photos are never touched by this route,
   * and an import has none.
   */
  const doUndo = useMutation({
    mutationFn: async () => {
      const ids = created ?? []
      let deleted = 0
      for (let i = 0; i < ids.length; i += IMPORT_CHUNK) {
        const ack = await deleteItems(ids.slice(i, i + IMPORT_CHUNK))
        deleted += ack.deleted
      }
      return deleted
    },
    onSuccess: (deleted) => {
      void queryClient.invalidateQueries({ queryKey: ['claim-items', claimId] })
      void queryClient.invalidateQueries({ queryKey: ['claim', claimId] })
      setCreated([])
      setNotice(
        `Removed ${fmtInt(deleted)} ${deleted === 1 ? 'line' : 'lines'}. The claim is back to where it was before this import — your file is unchanged, so you can fix it and import again.`,
      )
    },
    onError: fail('Could not undo the import'),
  })

  const guard = guardImport(rows)
  /* What the mapped Source-link column really holds. Dropped silently once. */
  const links = parsed ? checkSourceLinks(parsed.rows, mapping) : null
  /* Not a blocker -- stated, then imported as blank lines. See planImportPasses. */
  const blanks = price ? blankRowIndexes(rows).length : 0
  const filePriced = preview ? (preview.file_priced ?? localFilePriced) : localFilePriced
  const truncation = preview
    ? truncationWarning(preview.would_truncate, preview.would_drop, preview.total_rows)
    : null
  /* What the server will actually create. The button said total_rows while
     the panel above it said 290 of those would not fit. */
  const willImport = preview
    ? Math.max(0, preview.total_rows - (preview.would_truncate ? preview.would_drop : 0))
    : 0

  return (
    <div className="k-intake">
      <AppHeader />

      <div className="k-intake-body">
        <div>
          <Link to={`/claims/${claimId}`} className="k-crumb">
            <Icon d={I.chevleft} size={13} /> Back to claim
          </Link>
          <h1 className="k-claims-h1">Import a written list</h1>
          <p className="k-claims-sub">
            A typed or exported inventory — PDF, CSV or Excel — with no photographs. Each row
            becomes a line item and prices from its description.
          </p>
        </div>

        <div className="k-wi-steps">
          {STEPS.map((label, i) => {
            // Lifted from design/components/written-import.jsx (WI_Step): the
            // pill is .k-wi-step; .k-wi-step-n is only the 19px number badge.
            const finished = i < step || (i === 3 && step === 3 && doImport.isSuccess)
            const state = finished ? 'done' : i === step ? 'on' : 'off'
            return (
              <div key={label} className={`k-wi-step k-wi-step--${state}`}>
                <span className="k-wi-step-n">
                  {state === 'done' ? <Icon d={I.check} size={11} /> : i + 1}
                </span>
                <span>{label}</span>
              </div>
            )
          })}
        </div>

        {notice ? (
          <div className="k-skipline">
            <Icon d={I.info} size={13} />
            <span style={{ flex: 1 }}>{notice}</span>
            <button type="button" className="k-link" onClick={() => setNotice(null)}>
              Dismiss
            </button>
          </div>
        ) : null}

        {/* ── 1 · Upload. Server-side parse; no browser parser, ever. ── */}
        {step === 0 ? (
          <section className="k-intake-section">
            <div
              className={`k-dropzone${over ? ' k-dropzone--over' : ''}`}
              // The whole zone opens the picker, like Add receipts: the shared
              // .k-dropzone style shows a pointer and a hover state, so a click
              // that did nothing would be a dead end. The input lives inside
              // the zone, so its own click must not re-trigger this.
              onClick={(e) => {
                if (e.target === fileRef.current || doParse.isPending) return
                fileRef.current?.click()
              }}
              onDragOver={(e) => {
                if (doParse.isPending) return
                e.preventDefault()
                if (!over) setOver(true)
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false)
              }}
              onDrop={(e) => {
                e.preventDefault()
                setOver(false)
                const fs = [...(e.dataTransfer.files ?? [])]
                if (fs.length > 0 && !doParse.isPending) doParse.mutate(fs)
              }}
            >
              <div className="k-dropzone-inner">
                <div className="k-dropzone-icon">
                  <Icon d={I.file} size={26} />
                </div>
                <div
                  style={{
                    fontFamily: 'var(--k-font-display)',
                    fontSize: 26,
                    letterSpacing: '-0.02em',
                  }}
                >
                  Drop the inventory file.
                </div>
                <div style={{ fontSize: 13, color: 'var(--k-fg-3)', marginTop: 6 }}>
                  PDF, CSV, XLSX or XLS — or photograph the pages and drop those in, up to{' '}
                  {IMAGE_PARSE_MAX} at a time. Kevin reads it and shows you every row before
                  anything is created.
                </div>
                <input
                  ref={fileRef}
                  type="file"
                  accept={PARSE_ACCEPT}
                  /* Multiple, for the photo case only: the pages of ONE list,
                     read together. parseInventory refuses a mixed pick. */
                  multiple
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const fs = [...(e.target.files ?? [])]
                    if (fs.length > 0) doParse.mutate(fs)
                    e.target.value = ''
                  }}
                />
                <div style={{ marginTop: 22 }} onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    className="k-btn"
                    disabled={doParse.isPending}
                    onClick={() => fileRef.current?.click()}
                  >
                    {doParse.isPending ? 'Reading…' : 'Choose file'}
                  </button>
                </div>
              </div>
              <div className="k-dropzone-ghosts" />
            </div>

            {/*
              * THE TEMPLATE, WHERE SOMEONE ABOUT TO IMPORT WILL SEE IT.
              *
              * It already existed at /contents-inventory-template and was
              * linked from the marketing footer alone -- no use at all to an
              * adjuster standing on this screen with a file in hand. Owner,
              * 2026-12-03: *"Do we have a section on our site with the import
              * template that a person should use to upload. otherwise we're
              * going to run into issues like this"*.
              *
              * The lede has to say NO TEMPLATE IS NEEDED first, because that
              * is true and the opposite reading is expensive: a 697-row
              * export that imports perfectly would get retyped into our
              * layout by someone who thought it was required.
              *
              * The blank file deliberately carries no price column
              * (PRICE_FIELDS, import-rules.ts) -- it is the one you hand an
              * insured, and what an insured writes beside an item is what
              * they paid, not a replacement cost. Saying so here stops the
              * adjuster concluding Kevin cannot take their prices, which it
              * now can.
              */}
            <div className="k-wi-tmpl">
              <div className="k-wi-tmpl-icon">
                <Icon d={I.download} size={17} />
              </div>
              <div className="k-wi-tmpl-body">
                <div className="k-wi-tmpl-t">Starting from scratch?</div>
                <p className="k-wi-tmpl-b">
                  Download a blank template to fill in. You don’t need it to import — Kevin
                  reads whatever columns your file already has, and you map them in the next
                  step. The template carries no price column on purpose: it is the one to hand
                  an insured. <Link to="/contents-inventory-template">How to fill it in →</Link>
                </p>
              </div>
              <div className="k-wi-tmpl-acts">
                <a
                  className="k-btn k-btn--sm"
                  href="/templates/contents-inventory-template.xlsx"
                  download
                >
                  <Icon d={I.download} size={12} /> Excel
                </a>
                <a
                  className="k-btn k-btn--sm k-btn--ghost"
                  href="/templates/contents-inventory-template.csv"
                  download
                >
                  <Icon d={I.download} size={12} /> CSV
                </a>
              </div>
            </div>
          </section>
        ) : null}

        {/* ── 2 · Map. Shown even when pre-filled. ── */}
        {step === 1 && parsed ? (
          <section className="k-intake-section">
            <div className="k-wi-filebar">
              <Icon d={I.file} size={13} />
              <span>{parsed.filename ?? 'inventory'}</span>
              <Badge tone="quiet">{parsed.format.toUpperCase()}</Badge>
              <span style={{ color: 'var(--k-fg-4)' }}>
                {fmtInt(parsed.row_count)} rows
                {parsed.heading_count
                  ? ` · ${fmtInt(parsed.heading_count)} look like section headings`
                  : ''}
              </span>
            </div>

            <p className="k-claims-sub" style={{ marginTop: 12 }}>
              These are your file’s columns, in the order they appear in it. Say what each one
              is — a wrong Description column changes what gets searched, and{' '}
              <strong>Room stays its own column</strong> so a room name never lands in the search
              query. A column left “—” is not imported.
            </p>

            {headerIsData ? (
              <div style={{ marginTop: 12 }}>
                <Alert
                  tone="error"
                  title="The first row of this file was read as the column names"
                >
                  It looks like an item, not a heading —{' '}
                  <strong>
                    {parsed.headers
                      .map((c) => c.trim())
                      .filter(Boolean)
                      .slice(0, 4)
                      .join(' · ')}
                  </strong>
                  . Kevin always treats row 1 as the header, so that row is <strong>not</strong> in
                  the {fmtInt(parsed.row_count)} below and will not be imported. Add a header row
                  to the file and upload it again, or import these and add that one line on the
                  worksheet.
                </Alert>
              </div>
            ) : parsed.header_row === false || parsed.headers.length === 0 ? (
              <div className="k-skipline" style={{ marginTop: 12 }}>
                <Icon d={I.info} size={13} />
                {/*
                  * SAYS ONLY WHAT IS TRUE IN BOTH CASES. `header_row: false`
                  * now arrives two ways (BACKEND-PROMPTS 39): row 1 held
                  * values, so the columns are numbered and nothing is
                  * suggested; or row 1 was all labels, so its text DOES name
                  * the columns and it rides along as a deselected
                  * `likely_heading` row. Claiming the columns are numbered,
                  * or that nothing was guessed, is wrong in the second. The
                  * table underneath shows which it is.
                  */}
                <span>
                  Kevin didn’t find a header row in this file — every row is here, nothing was
                  skipped. Check the columns below and set any Kevin hasn’t, or add a header row
                  and upload again.
                </span>
              </div>
            ) : null}

            {mapping.rcv !== undefined ? (
              <div className="k-skipline" style={{ marginTop: 12 }}>
                <Icon d={I.info} size={13} />
                <span>
                  {localFilePriced > 0
                    ? `${fmtInt(localFilePriced)} ${localFilePriced === 1 ? 'row has' : 'rows have'} a unit cost. `
                    : 'No selected row has a unit cost above $0.00. '}
                  Those prices are used as given: the line is tagged Manual and never searched,
                  just as if you had typed it on the worksheet. Rows with no price are searched as
                  usual. Unmap the column to search every row instead.
                </span>
              </div>
            ) : null}

            {existingCount > 0 ? (
              <div className="k-skipline" style={{ marginTop: 12 }}>
                <Icon d={I.info} size={13} />
                <span>
                  {fmtInt(existingCount)} {existingCount === 1 ? 'row is' : 'rows are'} already
                  on this claim, so {existingCount === 1 ? 'it starts' : 'they start'} unticked.
                  Importing adds lines and never updates one — tick {existingCount === 1 ? 'it' : 'them'}{' '}
                  only to add a second copy.
                </span>
              </div>
            ) : null}

            {/* THE FILE'S COLUMNS, IN THE FILE'S ORDER, each sitting above the
                values it governs. It used to be the other way round: nine
                field-first selects in one flex row, which ran off the edge of
                the card, over sample rows printed as a single dot-joined
                string. Owner, 2026-12-03: *"we aren't mapping in order so
                description is first drop down but its 3rd"*. You cannot map
                columns you cannot see, and the two orders only ever agree by
                luck. Headings are PRE-DESELECTED, never dropped: it is the
                adjuster's list, and a wrong flag would silently delete
                property. */}
            <div className="k-wi-grid">
              <table className="k-wi-table">
                <thead>
                  <tr>
                    <th className="k-wi-c-n">Row</th>
                    {columnLabels.map((label, i) => {
                      const field = fieldAt(i)
                      return (
                        <th key={i} data-mapped={field ? '' : undefined}>
                          <div className="k-wi-colname" title={label}>
                            {label}
                          </div>
                          <select
                            className="k-fselect"
                            aria-label={`What is ${label}?`}
                            value={field ?? ''}
                            onChange={(e) => setColumnField(i, e.target.value as MappableField | '')}
                          >
                            <option value="">—</option>
                            {MAPPABLE.map((f) => (
                              <option key={f} value={f}>
                                {FIELD_LABEL[f]}
                              </option>
                            ))}
                          </select>
                        </th>
                      )
                    })}
                    <th className="k-wi-c-flag" />
                  </tr>
                </thead>
                <tbody>
                  {parsed.rows.slice(0, 60).map((r) => (
                    <tr key={r.index} data-off={!selected.has(r.index) || undefined}>
                      <td className="k-wi-c-n">
                        <label className="k-wi-pick">
                          <input
                            type="checkbox"
                            checked={selected.has(r.index)}
                            onChange={() =>
                              setSelected((prev) => {
                                const next = new Set(prev)
                                if (next.has(r.index)) next.delete(r.index)
                                else next.add(r.index)
                                return next
                              })
                            }
                          />
                          <span>{r.index + 1}</span>
                        </label>
                      </td>
                      {columnLabels.map((_, i) => (
                        <td key={i} data-mapped={fieldAt(i) ? '' : undefined} title={r.cells[i] ?? ''}>
                          {r.cells[i] ?? ''}
                        </td>
                      ))}
                      <td className="k-wi-c-flag">
                        {r.likely_heading ? <Badge tone="quiet">Heading</Badge> : null}
                        {r.existing_line != null ? (
                          <Badge tone="quiet">
                            Line {String(r.existing_line).padStart(4, '0')}
                          </Badge>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {parsed.rows.length > 60 ? (
              <p className="k-note" style={{ marginTop: 8 }}>
                Showing the first 60 of {fmtInt(parsed.rows.length)} rows. The rest are included
                unless you deselect them.
              </p>
            ) : null}

            <div className="k-intake-actions">
              <button type="button" className="k-btn k-btn--ghost" onClick={() => setStep(0)}>
                Back
              </button>
              <button
                type="button"
                className="k-btn"
                disabled={doPreview.isPending || mapping.description === undefined || rows.length === 0}
                title={
                  mapping.description === undefined
                    ? 'Map the Description column first — it is what Kevin searches on'
                    : undefined
                }
                onClick={() => doPreview.mutate()}
              >
                {doPreview.isPending ? 'Checking…' : `Check ${fmtInt(rows.length)} rows →`}
              </button>
            </div>
          </section>
        ) : null}

        {/* ── 3 · Review. The dry run: creates nothing, spends nothing. ── */}
        {step === 2 && preview ? (
          <section className="k-intake-section">
            <div className="k-wi-filebar">
              <span>
                <strong>{fmtInt(preview.total_rows)}</strong> rows checked · nothing created yet
              </span>
            </div>

            <div style={{ display: 'flex', gap: 22, margin: '14px 0' }}>
              {(
                [
                  ...(filePriced > 0
                    ? ([['Your price', filePriced, 'neutral']] as [string, number, string][])
                    : []),
                  ['Will price', preview.priceable, 'ok'],
                  ['Needs your price', preview.needs_manual, 'neutral'],
                  ['No content class', preview.uncategorised, 'neutral'],
                ] as [string, number, string][]
              ).map(([label, value, tone]) => (
                <div key={label} className="k-billing-cell">
                  <div
                    className="k-billing-v"
                    style={{
                      color:
                        value === 0
                          ? 'var(--k-fg-4)'
                          : tone === 'ok'
                            ? 'var(--k-ok)'
                            : 'var(--k-fg-2)',
                    }}
                  >
                    {fmtInt(value)}
                  </div>
                  <div className="k-billing-l">{label}</div>
                </div>
              ))}
            </div>

            {preview.uncategorised > 0 ? (
              <div className="k-skipline">
                <Icon d={I.info} size={13} />
                <span>
                  {fmtInt(preview.uncategorised)} rows have no content class. They will import and
                  price — content class drives depreciation, so set it on those rows in the
                  worksheet afterwards.
                </span>
              </div>
            ) : null}

            {truncation ? (
              <div className="k-reject">
                <div className="k-reject-hd">
                  <Icon d={I.warn} size={14} />
                  <span className="k-reject-t">This file is bigger than your allowance</span>
                </div>
                <div className="k-reject-ft">{truncation}</div>
                {/* Rule 9c wants the way out beside the warning, not just the
                    word "credits" in a sentence. */}
                <div style={{ marginTop: 10 }}>
                  <Link className="k-btn k-btn--sm" to="/settings/billing">
                    Add credits
                  </Link>
                </div>
              </div>
            ) : null}

            <div className="k-wi-rows">
              {preview.rows.slice(0, 60).map((r) => (
                <div key={r.index} className="k-wi-row">
                  <span className="k-wi-row-n">{r.index + 1}</span>
                  <span className="k-wi-row-cells">
                    {/* Identity-first, as it will actually be searched. */}
                    {r.description}
                    {r.room ? (
                      <span style={{ color: 'var(--k-fg-4)' }}> · {r.room}</span>
                    ) : null}
                  </span>
                  {r.price_source === 'file' || r.reason === 'file_priced' || (r.rcv ?? 0) > 0 ? (
                    <Badge tone="quiet">Your price · {fmtUSD(r.rcv ?? rows[r.index]?.rcv)}</Badge>
                  ) : r.will_price ? null : (
                    <Badge tone="quiet">{r.reason ?? 'Not priced'}</Badge>
                  )}
                </div>
              ))}
            </div>

            <label
              style={{
                display: 'flex',
                gap: 8,
                alignItems: 'flex-start',
                marginTop: 14,
                fontSize: 12.5,
              }}
            >
              <input
                type="checkbox"
                checked={price}
                onChange={(e) => setPrice(e.target.checked)}
                style={{ marginTop: 2 }}
              />
              <span>
                {filePriced > 0 ? 'Search prices for the rest now' : 'Price these now'}
                {/* price:false is NOT a dry run -- it still creates every row.
                    The copy says exactly that. */}
                <span style={{ display: 'block', fontSize: 11.5, color: 'var(--k-fg-4)' }}>
                  {filePriced > 0
                    ? 'Rows with your own price keep it either way. Unchecked imports the rest unpriced for you to price later.'
                    : 'Unchecked still imports every row — it just leaves them unpriced for you to price later.'}
                </span>
              </span>
            </label>

            {links?.mapped && links.notUrl > 0 && links.usable === 0 ? (
              <Alert
                tone="error"
                title="No links will be imported"
                action={
                  <button
                    type="button"
                    className="k-btn k-btn--ghost k-btn--sm"
                    onClick={() => setStep(0)}
                  >
                    Choose a different file
                  </button>
                }
              >
                Your Source link column holds {links.sample ? `“${links.sample}”` : 'text'},
                not a web address — {fmtInt(links.notUrl)}{' '}
                {links.notUrl === 1 ? 'row' : 'rows'} of it.{' '}
                {parsed?.format === 'csv'
                  ? 'A CSV cannot carry a hyperlink: when a spreadsheet is downloaded as CSV the address is thrown away and only the words stay. Download the same sheet as Excel (.xlsx) and the links come through.'
                  : 'The cells need the full address, starting http:// or https://.'}{' '}
                Everything else on this screen imports normally.
              </Alert>
            ) : links?.mapped && links.notUrl > 0 ? (
              <div className="k-skipline">
                <Icon d={I.warn} size={13} />
                <span>
                  {fmtInt(links.usable)} of your Source link cells are web addresses and will be
                  imported. {fmtInt(links.notUrl)} hold {links.sample ? `“${links.sample}”` : 'other text'}{' '}
                  and will be left out — a link has to start http:// or https://.
                </span>
              </div>
            ) : null}

            {blanks > 0 ? (
              <div className="k-skipline">
                <Icon d={I.info} size={13} />
                <span>
                  {blanks === 1
                    ? '1 row has nothing to search on, so it comes in as a blank line for you to fill in.'
                    : `${fmtInt(blanks)} rows have nothing to search on, so they come in as blank lines for you to fill in.`}{' '}
                  {blanks === 1 ? 'It costs' : 'They cost'} nothing — your allowance is charged
                  when Kevin prices an item.
                </span>
              </div>
            ) : null}

            <div className="k-intake-actions">
              <button type="button" className="k-btn k-btn--ghost" onClick={() => setStep(1)}>
                Back
              </button>
              <button
                type="button"
                className="k-btn"
                disabled={!guard.ok || doImport.isPending}
                onClick={() => {
                  setStep(3)
                  doImport.mutate()
                }}
              >
                {/* SEARCHES, not rows: each priced item is a comp search plus a
                    merchant-link resolution. */}
                {/* When the allowance cuts the file short the button names
                    what will land, not what was offered. */}
                {preview.would_truncate
                  ? `Import ${fmtInt(willImport)} of ${fmtInt(preview.total_rows)} →`
                  : filePriced > 0
                    ? `Import ${fmtInt(preview.total_rows)} →`
                    : price
                      ? `Import & price ${fmtInt(preview.priceable)} →`
                      : `Import ${fmtInt(preview.total_rows)} unpriced →`}
              </button>
            </div>
            <span className="k-ifield-hint">
              {price
                ? confirmSpend(preview.estimated_searches, preview.priceable, filePriced)
                : confirmSpend(0, 0, filePriced)}
            </span>
          </section>
        ) : null}

        {/* ── 4 · Import. The only step that creates anything. ── */}
        {step === 3 ? (
          <section className="k-intake-section">
            <div style={{ fontSize: 14 }}>
              {doImport.isPending
                ? `Importing… batch ${fmtInt((progress?.done ?? 0) + 1)} of ${fmtInt(progress?.total ?? 1)}`
                : doImport.isError
                  ? 'Import stopped'
                  : 'Imported'}
            </div>
            <div className="k-progress" style={{ marginTop: 10, maxWidth: 460 }}>
              <div
                className="k-progress-bar"
                style={{
                  width: `${progress && progress.total ? Math.round((progress.done / progress.total) * 100) : 0}%`,
                }}
              />
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--k-fg-3)', marginTop: 8 }}>
              {fmtInt(progress?.created ?? 0)} line items created
            </div>

            {doImport.isError ? (
              <div className="k-intake-actions">
                <Link to={`/claims/${claimId}`} className="k-btn k-btn--ghost">
                  Open worksheet
                </Link>
                {/* Resumes at the FAILED chunk. Restarting would duplicate every
                    row already created. */}
                <button type="button" className="k-btn" onClick={() => doImport.mutate()}>
                  Resume from batch {fmtInt((progress?.done ?? 0) + 1)}
                </button>
              </div>
            ) : doImport.isSuccess ? (
              <div className="k-intake-actions">
                <Link to={`/claims/${claimId}`} className="k-btn">
                  Open worksheet
                </Link>
                {/* The ONE window in which an import is reversible in one click.
                    Leave the screen and it is 697 checkboxes again. */}
                {created && created.length > 0 ? (
                  <button
                    type="button"
                    className="k-btn k-btn--ghost"
                    disabled={doUndo.isPending}
                    onClick={() => {
                      if (undoArmed) doUndo.mutate()
                      else setUndoArmed(true)
                    }}
                  >
                    {doUndo.isPending
                      ? 'Removing…'
                      : undoArmed
                        ? `Yes — remove all ${fmtInt(created.length)}`
                        : 'Undo this import'}
                  </button>
                ) : null}
              </div>
            ) : null}

            {doImport.isSuccess && created && created.length > 0 ? (
              <span className="k-ifield-hint">
                {undoArmed
                  ? 'Deletes the lines this import created and nothing else. Your file is untouched, so you can import it again.'
                  : 'Wrong file, or a column that did not come through? Undo removes exactly these lines while you are on this screen.'}
              </span>
            ) : null}
          </section>
        ) : null}
      </div>
    </div>
  )
}
