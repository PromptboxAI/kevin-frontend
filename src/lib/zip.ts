import { BlobReader, BlobWriter, ZipReader } from '@zip.js/zip.js'

/**
 * A .zip is expanded in the BROWSER -- the archive itself is never posted.
 *
 * Extraction is SEQUENTIAL. A ZipReader holds a file position, so concurrent
 * getData() calls on one reader corrupt the stream and the library reports
 * "Overlapped entries / possible zip bomb" -- which reads like a malicious
 * archive but is our own concurrency bug. Use for..of with await, never
 * Promise.all. (Upload, downstream of this, is what parallelises.)
 */

/** Junk the OS stores beside photos. Filtered locally, never sent. */
const JUNK = /(^|\/)(__MACOSX\/|\.DS_Store$|Thumbs\.db$|\._)/i
const IMAGE = /\.(jpe?g|png|webp|gif|heic|heif)$/i

/**
 * What counts as a receipt inside an archive: the photo set plus PDFs, since
 * an order confirmation is usually a PDF. Pass it as `keep` -- the default
 * stays images-only so the photo path is unchanged.
 */
export const RECEIPT_IN_ZIP = /\.(jpe?g|png|webp|heic|heif|pdf)$/i

export type ZipProgress = { name: string; read: number; total: number }

export type ZipResult = {
  files: File[]
  /** OS junk dropped locally -- counted so the tally can stay honest. */
  junk: number
}

/**
 * The FIRST read of a freshly-made archive can fail, and the same file opens
 * on the second try.
 *
 * Reported as "initial zip drop always says it couldn't be opened but then
 * works on the second try", with zip.js reporting "File format is not
 * recognized" -- which it throws when it cannot find the end-of-central-
 * directory record at the tail of the blob. A synthetic deflate archive built
 * in the page opens first time, so this is not zip.js warming up; it is the
 * FILE not being wholly readable yet. On Windows that has several ordinary
 * causes and we cannot tell them apart from here: a OneDrive placeholder
 * being hydrated on first access, an antivirus scan holding the handle, or an
 * archive still being written when the drag began.
 *
 * All of them resolve the same way -- read it again a moment later -- which
 * is exactly what the adjuster was doing by hand. A fresh ZipReader over a
 * fresh BlobReader each time: the failed reader is spent, and reusing it
 * fails again for a different reason.
 */
const OPEN_ATTEMPTS = 3
const OPEN_RETRY_MS = 350

async function openEntries(archive: File) {
  let last: unknown
  for (let attempt = 1; attempt <= OPEN_ATTEMPTS; attempt++) {
    const reader = new ZipReader(new BlobReader(archive))
    try {
      return { reader, entries: await reader.getEntries() }
    } catch (e) {
      last = e
      await reader.close().catch(() => {})
      if (attempt < OPEN_ATTEMPTS) await new Promise((r) => setTimeout(r, OPEN_RETRY_MS * attempt))
    }
  }
  throw last
}

export async function expandZip(
  archive: File,
  onProgress?: (p: ZipProgress) => void,
  keep: RegExp = IMAGE,
): Promise<ZipResult> {
  // An empty file has a cause of its own, and "format is not recognized"
  // describes it badly.
  if (archive.size === 0) throw new Error('That file is empty (0 bytes)')
  const opened = await openEntries(archive)
  const reader = opened.reader
  try {
    const entries = opened.entries.filter((e) => !e.directory)
    const wanted = entries.filter((e) => !JUNK.test(e.filename) && keep.test(e.filename))
    const junk = entries.length - wanted.length

    const files: File[] = []
    let read = 0
    // Sequential by contract -- see the note above.
    for (const entry of wanted) {
      onProgress?.({ name: archive.name, read, total: wanted.length })
      if (!entry.getData) continue
      const blob = await entry.getData(new BlobWriter())
      const base = entry.filename.split('/').pop() || entry.filename
      files.push(new File([blob], base, { type: blobTypeFor(base) }))
      read += 1
    }
    onProgress?.({ name: archive.name, read, total: wanted.length })
    return { files, junk }
  } finally {
    await reader.close()
  }
}

function blobTypeFor(name: string): string {
  const ext = name.toLowerCase().split('.').pop()
  if (ext === 'pdf') return 'application/pdf'
  if (ext === 'png') return 'image/png'
  if (ext === 'webp') return 'image/webp'
  if (ext === 'gif') return 'image/gif'
  if (ext === 'heic' || ext === 'heif') return 'image/heic'
  return 'image/jpeg'
}

/** Same local filter, applied to a folder pick. */
export function keepPhotos(files: File[]): { kept: File[]; junk: number } {
  const kept = files.filter((f) => !JUNK.test(f.webkitRelativePath || f.name) && IMAGE.test(f.name))
  return { kept, junk: files.length - kept.length }
}
