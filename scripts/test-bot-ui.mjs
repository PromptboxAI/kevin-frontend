// The chat panel's logic, asserted.
//
//   node --experimental-strip-types --test scripts/test-bot-ui.mjs
//   (or: npm run test:bot-ui)
//
// Lives in scripts/ because the app tsconfig pins `types` to vite/client, so
// a node:test file under src/ would fail `tsc -b`. The module has no imports,
// so Node loads it directly — the same arrangement as the other *-rules tests.
//
// The cases that matter here are the ones a browser would only show you
// intermittently: an SSE frame split across two network reads, and a blocked
// verdict arriving after the text is already on screen.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  EMPTY_STREAM,
  MAX_HISTORY_TURNS,
  applyFrame,
  deadEndCopy,
  deadEndFor,
  hasAnswer,
  needsHumanCheck,
  parseSse,
  showsBotPanel,
  sourceHref,
  streamToAnswer,
  trimHistory,
  visibleSources,
} from '../src/lib/bot-ui-rules.ts'

/* -- dead ends ------------------------------------------------------------ */

test('every reason has copy, for both bots, and none of it is an error page', () => {
  for (const audience of ['public', 'adjuster']) {
    for (const reason of ['no_match', 'guard', 'refusal', 'unavailable']) {
      const copy = deadEndCopy(audience, reason)
      assert.ok(copy.head.length > 0 && copy.body.length > 0, `${audience}/${reason} is empty`)
      assert.doesNotMatch(
        `${copy.head} ${copy.body}`,
        /error|went wrong|oops|sorry/i,
        `${audience}/${reason} reads like a failure`,
      )
    }
  }
})

test('a blocked answer never explains itself', () => {
  // The guard's findings name what rule 10 keeps internal. Quoting one to a
  // visitor would publish exactly what the guard withheld.
  for (const audience of ['public', 'adjuster']) {
    const copy = deadEndCopy(audience, 'guard')
    assert.doesNotMatch(
      `${copy.head} ${copy.body}`,
      /rule|median|listing was|vendor|policy|violat/i,
      `${audience}/guard leaks why`,
    )
  }
})

test('an unknown or absent reason still gets copy', () => {
  assert.equal(deadEndCopy('public', null).head, deadEndCopy('public', 'unavailable').head)
  assert.ok(deadEndCopy('adjuster', 'something-new').head.length > 0)
})

test('hasAnswer is false for blocked, reasoned or empty answers', () => {
  assert.equal(hasAnswer({ answer: 'Pro is $249 a month.', blocked: false, reason: null }), true)
  assert.equal(hasAnswer({ answer: 'Pro is $249 a month.', blocked: true, reason: null }), false)
  assert.equal(hasAnswer({ answer: '', blocked: false, reason: null }), false)
  assert.equal(hasAnswer({ answer: '   ', blocked: false, reason: null }), false)
  assert.equal(hasAnswer({ answer: 'text', blocked: false, reason: 'no_match' }), false)
})

/* -- history and the human check ------------------------------------------ */

test('history is capped without capping the conversation', () => {
  const turns = Array.from({ length: 40 }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'assistant',
    content: `t${i}`,
  }))
  const trimmed = trimHistory(turns)
  assert.ok(trimmed.length <= MAX_HISTORY_TURNS)
  assert.equal(trimmed[0].role, 'user', 'history must not open on an assistant turn')
  assert.equal(trimmed.at(-1).content, 't39')
})

test('a short history is passed through intact', () => {
  const turns = [
    { role: 'user', content: 'what does it cost?' },
    { role: 'assistant', content: '$249 a month.' },
  ]
  assert.deepEqual(trimHistory(turns), turns)
})

test('the human check is per session, and only on the public bot', () => {
  assert.equal(needsHumanCheck('public', null), true)
  assert.equal(needsHumanCheck('public', 'sess_123'), false, 'should not re-challenge mid-session')
  assert.equal(needsHumanCheck('adjuster', null), false, 'a signed-in adjuster is already known')
})

test('with no site key the panel does not gate on a check it cannot perform', () => {
  // Found by running it: a dev build has no key, the widget cannot draw, and
  // the composer stayed disabled with nothing on screen to explain why. The
  // server fails closed regardless, so the question goes and comes back as an
  // honest dead end.
  assert.equal(needsHumanCheck('public', null, false), false)
  assert.equal(needsHumanCheck('public', null, true), true)
})

/* -- SSE parsing ---------------------------------------------------------- */

test('whole frames are parsed and the partial tail is kept', () => {
  const { frames, rest } = parseSse('event: token\ndata: Pro is \n\nevent: token\ndata: $249\n\nevent: to')
  assert.deepEqual(frames, [
    { event: 'token', data: 'Pro is ' },
    { event: 'token', data: '$249' },
  ])
  assert.equal(rest, 'event: to', 'the half-frame must survive to the next read')
})

test('a frame split across two reads is not lost', () => {
  // The failure this prevents: parsing per network chunk drops the last
  // sentence of an answer roughly whenever the window closes mid-frame.
  let buffer = ''
  const text = []
  for (const chunk of ['event: token\ndata: the price of ', 'a single', ' listing\n\nevent: done\ndata: {}\n\n']) {
    buffer += chunk
    const { frames, rest } = parseSse(buffer)
    buffer = rest
    for (const f of frames) if (f.event === 'token') text.push(f.data)
  }
  assert.equal(text.join(''), 'the price of a single listing')
  assert.equal(buffer, '')
})

test('CRLF, comments and multi-line data are handled', () => {
  const { frames } = parseSse(': keep-alive\r\n\r\nevent: token\r\ndata: one\r\ndata: two\r\n\r\n')
  assert.deepEqual(frames, [{ event: 'token', data: 'one\ntwo' }])
})

test('a bare data frame defaults to the message event', () => {
  const { frames } = parseSse('data: hello\n\n')
  assert.deepEqual(frames, [{ event: 'message', data: 'hello' }])
})

/* -- the stream reducer --------------------------------------------------- */

const fold = (frames) => frames.reduce(applyFrame, EMPTY_STREAM)

test('tokens accumulate in order', () => {
  const state = fold([
    { event: 'token', data: 'Pro is ' },
    { event: 'token', data: '$249 a month.' },
  ])
  assert.equal(state.text, 'Pro is $249 a month.')
  assert.equal(state.done, false)
})

test('blocked throws away what was already rendered', () => {
  // The whole reason the panel cannot just append and forget.
  const state = fold([
    { event: 'token', data: 'Past the allowance it is $0.20 an item' },
    { event: 'blocked', data: '' },
  ])
  assert.equal(state.text, '', 'the retracted text must not stay on screen')
  assert.equal(state.blocked, true)
  assert.equal(state.reason, 'guard')
  assert.equal(state.done, true)
})

test("blocked shows the server's own message in place of the retracted text", () => {
  // The frame names are the route's (backend, 2026-11-29): stage · delta ·
  // done · blocked. `blocked` carries the wording to show, so the two guards
  // cannot tell a visitor two different things.
  const state = fold([
    { event: 'delta', data: 'Past the allowance it is $0.20 an item' },
    { event: 'blocked', data: JSON.stringify({ answer: 'Better answered by a person.' }) },
  ])
  assert.equal(state.text, 'Better answered by a person.')
  assert.equal(state.blocked, true)
  assert.equal(hasAnswer(streamToAnswer(state)), false, 'a blocked answer is never rendered as prose')
})

test('a stage frame is progress, not transcript', () => {
  // Appending it would write "thinking" into the middle of the answer.
  const state = fold([
    { event: 'stage', data: JSON.stringify({ stage: 'queued' }) },
    { event: 'delta', data: 'Pro is $249 a month.' },
    { event: 'stage', data: JSON.stringify({ stage: 'thinking' }) },
  ])
  assert.equal(state.text, 'Pro is $249 a month.')
})

test('the dead end prefers the server wording, and falls back to ours', () => {
  const fromServer = deadEndFor('public', {
    answer: 'Better answered by a person.',
    blocked: true,
    reason: null,
  })
  assert.equal(fromServer.body, 'Better answered by a person.')
  assert.ok(fromServer.head.length > 0, 'the heading stays local — it is voice, not policy')

  const local = deadEndFor('public', { answer: '', blocked: true, reason: null })
  assert.equal(local.body, deadEndCopy('public', 'guard').body)
})

test('done carries the sources and the session id', () => {
  const state = fold([
    { event: 'token', data: 'Credits are $0.75 an item.' },
    {
      event: 'done',
      data: JSON.stringify({
        session_id: 'sess_abc',
        sources: [{ title: 'Plans', anchor: '/docs/billing-plans#credits', kind: 'docs', row_id: null }],
      }),
    },
  ])
  assert.equal(state.done, true)
  assert.equal(state.sessionId, 'sess_abc')
  assert.equal(state.sources.length, 1)
  assert.equal(streamToAnswer(state).answer, 'Credits are $0.75 an item.')
})

test('an unknown event is ignored rather than fatal', () => {
  const state = fold([
    { event: 'token', data: 'hello' },
    { event: 'something-new-in-2027', data: '{}' },
    { event: 'token', data: ' there' },
  ])
  assert.equal(state.text, 'hello there')
})

test('malformed JSON in a frame does not lose the answer', () => {
  const state = fold([
    { event: 'token', data: 'an answer' },
    { event: 'done', data: 'not json at all' },
  ])
  assert.equal(state.text, 'an answer')
  assert.equal(state.done, true)
})

test('an error frame clears the text and reads as unavailable', () => {
  const state = fold([
    { event: 'token', data: 'half an answer' },
    { event: 'error', data: '' },
  ])
  assert.equal(state.text, '')
  assert.equal(state.reason, 'unavailable')
})

/* -- where the panel appears ---------------------------------------------- */

const PUBLIC_ROUTES = ['/', '/pricing', '/product', '/compare/kevin-vs-enservio', '/docs', '/sign-in', '/status', '/sample', '/claims/sample']

test('the panel shows on marketing and docs routes', () => {
  for (const path of ['/', '/pricing', '/product', '/compare/kevin-vs-enservio', '/docs']) {
    assert.equal(showsBotPanel(path, PUBLIC_ROUTES), true, `${path} should have the panel`)
  }
  // Docs articles are generated from DOC_NAV, so they are matched by prefix
  // rather than listed in the route table.
  assert.equal(showsBotPanel('/docs/billing-plans', PUBLIC_ROUTES), true)
})

test('the panel stays off the forms, the status page and the demo claim', () => {
  for (const path of ['/sign-in', '/sign-up', '/forgot-password', '/status', '/sample', '/claims/sample']) {
    assert.equal(showsBotPanel(path, PUBLIC_ROUTES), false, `${path} should not have the panel`)
  }
})

test('the panel stays off the signed-in app and the client portal', () => {
  // Not in the public route table at all, so nothing has to list them.
  for (const path of ['/claims/CLM-2026-04412/worksheet', '/settings/billing', '/p/abc123', '/admin/accounts']) {
    assert.equal(showsBotPanel(path, PUBLIC_ROUTES), false, `${path} should not have the panel`)
  }
})

test('a trailing slash does not lose the panel', () => {
  assert.equal(showsBotPanel('/pricing/', PUBLIC_ROUTES), true)
  assert.equal(showsBotPanel('/', PUBLIC_ROUTES), true)
  assert.equal(showsBotPanel('/sign-in/', PUBLIC_ROUTES), false)
})

/* -- sources -------------------------------------------------------------- */

test('a row source needs a claim id, and links at the line', () => {
  const row = { title: 'Line 0070', anchor: null, kind: 'row', row_id: 70 }
  assert.equal(sourceHref(row), null, 'no claim id, no link')
  assert.equal(sourceHref(row, 'CLM-2026-04412'), '/claims/CLM-2026-04412/worksheet?row=70')
})

test('a docs source links at its anchor, and an off-site one is dropped', () => {
  assert.equal(
    sourceHref({ title: 'Plans', anchor: '/docs/billing-plans#credits', kind: 'docs', row_id: null }),
    '/docs/billing-plans#credits',
  )
  assert.equal(
    sourceHref({ title: 'Elsewhere', anchor: 'https://example.com', kind: 'page', row_id: null }),
    null,
  )
})

test('citations are deduped, capped at four, and never broken links', () => {
  const sources = [
    { title: 'Plans', anchor: '/docs/billing-plans', kind: 'docs', row_id: null },
    { title: 'Plans again', anchor: '/docs/billing-plans', kind: 'docs', row_id: null },
    { title: 'Pricing', anchor: '/pricing', kind: 'page', row_id: null },
    { title: 'Product', anchor: '/product', kind: 'page', row_id: null },
    { title: 'Security', anchor: '/security', kind: 'page', row_id: null },
    { title: 'Docs', anchor: '/docs', kind: 'page', row_id: null },
    { title: 'Orphan row', anchor: null, kind: 'row', row_id: 12 },
  ]
  const visible = visibleSources(sources)
  assert.equal(visible.length, 4)
  assert.deepEqual(
    visible.map((s) => s.anchor),
    ['/docs/billing-plans', '/pricing', '/product', '/security'],
  )
})
