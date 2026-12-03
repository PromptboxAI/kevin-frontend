/**
 * The K monogram, where a picture should be and there isn't one.
 *
 * Owner, 2026-12-03, looking at the processing feed after a receipt upload:
 * *"when a receipt is uploaded we should have our K logo instead of a broken
 * image."* A torn-page glyph reads as "something is broken"; on a line that
 * priced perfectly well from a PDF receipt, nothing is.
 *
 * ⚠️ THE WORDMARK RULE STILL HOLDS. CLAUDE.md: a K-monogram was explored and
 * rejected for the WORDMARK, and never substitutes for "Kevin." in nav, the
 * footer or page chrome. This is not that — it is a placeholder graphic in an
 * image slot, the same role the striped `<Thumb>` placeholder plays, and the
 * owner asked for it here specifically. Do not reach for it as a logo.
 *
 * Geometry is lifted from `public/favicon.svg` so the two cannot drift, with
 * one change: the colours are the kevin.css OKLCH tokens rather than the
 * favicon's baked hex. A favicon renders in browser chrome, outside the
 * page's colour context, and has to hard-code them; this draws inside the
 * page and should follow the theme like everything else.
 */
export default function KevinMark({
  size = 36,
  /** A tile fills its box; a bare mark sits on whatever is behind it. */
  tile = true,
  title,
}: {
  size?: number
  tile?: boolean
  title?: string
}) {
  return (
    <svg
      viewBox="0 0 64 64"
      width={size}
      height={size}
      role="img"
      aria-label={title ?? 'Kevin'}
      style={{ display: 'block', flex: '0 0 auto' }}
    >
      {title ? <title>{title}</title> : null}
      {tile ? <rect width="64" height="64" rx="14" fill="var(--k-accent)" /> : null}
      <g
        stroke={tile ? 'var(--k-bg)' : 'var(--k-accent)'}
        strokeWidth="6.5"
        strokeLinecap="square"
        fill="none"
      >
        <path d="M19 17 V47" />
        <path d="M19 34.5 L34 17" />
        <path d="M19 31.5 L35 47" />
      </g>
      <circle cx="46.5" cy="43.5" r="4" fill={tile ? 'var(--k-bg)' : 'var(--k-accent)'} />
    </svg>
  )
}
