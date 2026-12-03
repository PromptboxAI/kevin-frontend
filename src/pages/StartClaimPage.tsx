import { useQuery } from '@tanstack/react-query'
import { Link, useParams } from 'react-router-dom'
import AppHeader from '../components/AppHeader'
import ClaimMissing from '../components/ClaimMissing'
import { I, Icon } from '../components/Icon'
import { ApiError, api } from '../lib/api'
import type { ClaimSummary } from '../lib/types'

/**
 * Step 03 — how this claim gets its items.
 *
 * The flow used to drop straight onto Add photos, which quietly said that
 * photographs were the way in and everything else was a detour. They are not:
 * a total loss arrives as a written list, a fire arrives as a shoebox of
 * receipts, and a short schedule is typed by hand. All four are first-class.
 *
 * ⛔ THE COPY ON CARDS 2 AND 3 IS THE POINT, not decoration. Receipts and a
 * written list both arrive as PDFs, and the difference between them is
 * invisible from the file: a receipt's printed price BECOMES the price and
 * nothing is searched, while a written list's rows are priced exactly like a
 * photographed item. The owner put a zip of order screenshots through Add
 * photos — the one door that throws away the price you can already see and
 * charges quota to go looking for a new one. Each card says what happens to
 * the price, because that is the choice being made.
 */

const H1: React.CSSProperties = {
  fontFamily: 'var(--k-font-display)',
  fontWeight: 400,
  fontSize: 34,
  letterSpacing: '-0.022em',
}

type Choice = {
  to: string
  /** A member of `I`; the icon set stores elements, not path strings. */
  icon: (typeof I)[keyof typeof I]
  title: string
  body: string
  /** What happens to the price — the line that prevents the wrong door. */
  price: string
}

const CHOICES: Choice[] = [
  {
    to: 'add-photos',
    icon: I.camera,
    title: 'Photos',
    body: 'Photographs of the property, straight from a phone or a folder. A zip is fine.',
    price: 'Kevin identifies each item and prices it from current listings.',
  },
  {
    to: 'receipts',
    icon: I.file,
    title: 'Receipts',
    body: 'Purchase receipts and order confirmations — images, PDFs or a zip of them.',
    price: 'The printed price becomes the price. Nothing is searched, and these do not count toward your plan.',
  },
  {
    to: 'import',
    icon: I.upload,
    title: 'A written list',
    body: 'An inventory you already have, as a PDF, CSV or Excel file.',
    price: 'Each row is priced the way a photographed item is.',
  },
]

export default function StartClaimPage() {
  const { claimId = '' } = useParams()

  const claim = useQuery({
    queryKey: ['claim', claimId],
    queryFn: () => api.get<ClaimSummary>(`/v1/claims/${encodeURIComponent(claimId)}`),
    retry: (count, err) => !(err instanceof ApiError && err.isMissing) && count < 2,
  })

  if (claim.error instanceof ApiError && claim.error.isMissing) {
    return <ClaimMissing claimId={claimId} />
  }

  const name = claim.data?.name || claimId
  const href = (slug: string) => `/claims/${encodeURIComponent(claimId)}/${slug}`

  return (
    <div className="k-intake">
      <AppHeader />

      <div className="k-intake-body">
        <div>
          <Link to={`/claims/${encodeURIComponent(claimId)}`} className="k-crumb" title="Back to the worksheet">
            <Icon d={I.chevleft} size={13} /> Back to {name}
          </Link>
          {/* "03" continues the new-claim form's 01/02 — the same step the
              Add photos screen used to be, now that it is one of three. */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="k-step-num">03</span>
            <h1 style={{ ...H1, margin: 0 }}>What do you have?</h1>
          </div>
          <p
            style={{
              fontSize: 14.5,
              lineHeight: 1.6,
              color: 'var(--k-fg-3)',
              margin: '10px 0 0',
              maxWidth: 620,
            }}
          >
            Any of these builds the same worksheet, and you can use more than one on a claim — add
            photos now and receipts later.
          </p>
        </div>

        {/* No .k-intake-section wrapper: three bordered cards inside a
            fourth bordered panel was a box in a box, and it flattened the
            cards into one grey field. The cards ARE the panel here. */}
        <section style={{ marginTop: 28 }}>
          <div className="k-start-grid">
            {CHOICES.map((c) => (
              <Link key={c.to} to={href(c.to)} className="k-start-card">
                <span className="k-start-card-body">
                  <span className="k-start-icon">
                    <Icon d={c.icon} size={19} />
                  </span>
                  <span className="k-start-card-t">{c.title}</span>
                  <span className="k-start-card-b">{c.body}</span>
                </span>
                {/* The consequence of choosing this card, on its own shelf. */}
                <span className="k-start-card-price">{c.price}</span>
              </Link>
            ))}
          </div>

          <p className="k-start-blank">
            Nothing to upload?{' '}
            <Link className="k-link" to={`/claims/${encodeURIComponent(claimId)}`}>
              Start a blank worksheet
            </Link>{' '}
            and type the items in. You can add any of the above to this claim later.
          </p>
        </section>
      </div>
    </div>
  )
}
