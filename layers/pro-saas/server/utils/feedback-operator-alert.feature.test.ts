import type { H3Event } from 'h3'
import type { LogSinkEntry } from '~~/shared/logging'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import feedbackThumbsPost from '~~/apps/marketing/server/api/feedback-thumbs.post'
import feedbackPost from '~~/apps/marketing/server/api/feedback.post'
import * as schema from '~~/layers/core/server/db/schema'
import { addLogSink, removeLogSink } from '~~/shared/logging'
import { migratedDatabase, proDatabase } from '~~/tests/support/migrated-d1'
import feedbackOperatorAlertsTask from '../tasks/email/feedback-operator-alerts'
import {
  attemptFeedbackOperatorAlert,
  boundFeedbackContext,
  countUnreadableFeedbackRows,
  FIRST_RETRY_DELAY_MS,
  isQualityComment,
  MAX_RETRY_DELAY_MS,
  owedFeedbackOperatorAlert,
  processDueFeedbackOperatorAlerts,
  retryDelayMs,
  selectDueFeedbackAlerts,
} from './feedback-operator-alert'
import { FEEDBACK_OPERATOR_EMAIL } from './feedback-received-email'

const mail = vi.hoisted(() => {
  vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
  vi.stubGlobal('defineTask', (task: unknown) => task)

  const sent: Array<{ to: string, subject: string, textBody: string, replyTo?: string }> = []
  let mode: 'deliver' | 'fail' | 'not_configured' | 'dev_skip' = 'deliver'
  let onSend: (() => Promise<void>) | null = null

  const sendEmail = vi.fn(async (message: { to: string, subject: string, textBody: string, replyTo?: string }) => {
    if (onSend)
      await onSend()
    if (mode === 'fail')
      throw new Error('Email Service unavailable')
    if (mode === 'not_configured')
      return { _tag: 'NotConfigured' as const }
    if (mode === 'dev_skip')
      return { _tag: 'Skipped' as const, reason: 'dev' as const }
    sent.push(message)
    return { _tag: 'Sent' as const }
  })

  return {
    sent,
    sendEmail,
    setMode: (next: typeof mode) => { mode = next },
    setOnSend: (fn: typeof onSend) => { onSend = fn },
    reset: () => {
      sent.length = 0
      mode = 'deliver'
      onSend = null
      sendEmail.mockClear()
    },
  }
})

vi.mock('~~/layers/core/server/utils/email', () => ({ sendEmail: mail.sendEmail }))
vi.mock('#layers/pro-saas/server/utils/rate-limit', () => ({ checkAnonymousFeedbackRateLimit: vi.fn(async () => undefined) }))

const MINUTE = 60_000
let sqlite: ReturnType<typeof migratedDatabase>
let db: ReturnType<typeof proDatabase>
let logs: Array<LogSinkEntry & { at: number }>
let sink: (entry: LogSinkEntry) => void
let pendingWaitUntil: Promise<unknown>[]
let nextBody: unknown
let nextReferer: string

function advanceClock(ms: number) {
  vi.setSystemTime(new Date(Date.now() + ms))
}

function nested(depth: number): Record<string, unknown> {
  let value: Record<string, unknown> = { leaf: true }
  for (let level = 0; level < depth; level++)
    value = { child: value }
  return value
}

async function postSiteFeedback(body: unknown, opts: { referer?: string, useWaitUntil?: boolean } = {}) {
  nextBody = body
  nextReferer = opts.referer ?? 'https://requestindexing.com/tools/google-indexing-checker'
  const event = (opts.useWaitUntil
    ? { waitUntil: (work: Promise<unknown>) => { pendingWaitUntil.push(work) } }
    : {}) as unknown as H3Event
  return (feedbackPost as unknown as (event: H3Event) => Promise<{ ok: boolean }>)(event)
}

async function postSiteThumbs(body: unknown, opts: { referer?: string } = {}) {
  nextBody = body
  nextReferer = opts.referer ?? 'https://requestindexing.com/tools/google-indexing-checker/'
  const event = {} as unknown as H3Event
  return (feedbackThumbsPost as unknown as (event: H3Event) => Promise<{ feedbackId?: number, thumbs: 'up' | 'down', stats: { up: number, down: number } }>)(event)
}

function storedRows() {
  return sqlite.prepare('SELECT feedback_id, path, comment, metadata FROM feedback ORDER BY feedback_id').all().map(row => ({
    id: row.feedback_id as number,
    path: row.path as string,
    comment: row.comment as string | null,
    metadata: typeof row.metadata === 'string' ? JSON.parse(row.metadata) as Record<string, unknown> : null,
  }))
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-14T08:00:00.000Z'))
  mail.reset()
  sqlite = migratedDatabase()
  db = proDatabase(sqlite)
  pendingWaitUntil = []
  logs = []
  sink = (entry) => {
    logs.push({ ...entry, at: Date.now() })
  }
  addLogSink(sink)
  vi.stubGlobal('useDrizzle', () => db)
  vi.stubGlobal('tables', schema)
  vi.stubGlobal('getHeader', (_event: unknown, name: string) => name.toLowerCase() === 'referer' ? nextReferer : undefined)
  vi.stubGlobal('readValidatedBody', async (_event: unknown, parse: (input: unknown) => unknown) => parse(nextBody))
})

afterEach(async () => {
  await Promise.allSettled(pendingWaitUntil)
  removeLogSink(sink)
  vi.useRealTimers()
  vi.unstubAllGlobals()
  sqlite.close()
})

describe('isQualityComment', () => {
  it.each([
    [null, false],
    [undefined, false],
    ['', false],
    ['   ', false],
    ['too short', false],
    ['aaaaaaaaaa', false],
    ['!!!!!!!!!!!!', false],
    ['   zzzzzzzzzz   ', false],
    ['singleword123', false],
    ['a b c d e f g', false],
    ['links are broken', true],
    ['  Result did not match GSC  ', true],
    ['https://example.com/very-long-url', true],
  ])('classifies %j as quality=%s', (comment, expected) => {
    expect(isQualityComment(comment)).toBe(expected)
  })
})

describe('boundFeedbackContext', () => {
  it('truncates deeply nested context objects beyond 4 levels', () => {
    const bounded = boundFeedbackContext({ a: { b: { c: { d: { e: 'deep' } } } } })
    expect(bounded).toEqual({ a: { b: { c: { d: '[truncated]' } } } })
  })
})

describe('retryDelayMs', () => {
  it('doubles from 10 minutes per attempt up to the 24 hour cap', () => {
    expect(retryDelayMs(1)).toBe(FIRST_RETRY_DELAY_MS)
    expect(retryDelayMs(2)).toBe(20 * MINUTE)
    expect(retryDelayMs(3)).toBe(40 * MINUTE)
    expect(retryDelayMs(8)).toBe(1280 * MINUTE)
    expect(retryDelayMs(9)).toBe(MAX_RETRY_DELAY_MS)
    expect(retryDelayMs(20)).toBe(MAX_RETRY_DELAY_MS)
  })
})

describe('marketing feedback operator alert delivery', () => {
  it('stores quality site comments with an Owed marker, sends email inline, and transitions to Delivered', async () => {
    const res = await postSiteFeedback({
      comment: 'The indexing checker missed a canonical redirect.',
      toolId: 'google-indexing-checker',
      context: { indexed: false },
    })

    expect(res).toEqual({ ok: true })
    expect(mail.sent).toHaveLength(1)
    expect(mail.sent[0]).toMatchObject({
      to: FEEDBACK_OPERATOR_EMAIL,
      subject: expect.stringContaining('/tools/google-indexing-checker'),
    })
    expect(mail.sent[0]!.textBody).toContain('The indexing checker missed a canonical redirect.')

    const [row] = storedRows()
    expect(row?.metadata).toMatchObject({
      source: 'tool-feedback',
      toolId: 'google-indexing-checker',
      context: { indexed: false },
      operatorAlert: {
        _tag: 'Delivered',
        source: 'site',
        attempts: 1,
      },
    })

    // A later sweep never resends a delivered alert.
    advanceClock(15 * MINUTE)
    await feedbackOperatorAlertsTask.run({} as never)
    expect(mail.sent).toHaveLength(1)
  })

  it('stores low-quality comments without an operatorAlert marker and sends no email', async () => {
    const res = await postSiteFeedback({
      comment: 'aaaaaaaaaa',
      toolId: 'google-indexing-checker',
    })

    expect(res).toEqual({ ok: true })
    expect(mail.sent).toHaveLength(0)

    const [row] = storedRows()
    expect(row?.comment).toBe('aaaaaaaaaa')
    expect(row?.metadata).not.toHaveProperty('operatorAlert')

    advanceClock(15 * MINUTE)
    await feedbackOperatorAlertsTask.run({} as never)
    expect(mail.sent).toHaveLength(0)
  })

  it('uses waitUntil without blocking the POST response when available', async () => {
    const gate = Promise.withResolvers<void>()
    mail.setOnSend(() => gate.promise)

    const res = await postSiteFeedback(
      { comment: 'Bulk checker stuck on large sitemap export.', toolId: 'bulk-indexing-checker' },
      { useWaitUntil: true },
    )

    expect(res).toEqual({ ok: true })
    expect(mail.sent).toHaveLength(0)
    expect(pendingWaitUntil).toHaveLength(1)

    gate.resolve()
    await Promise.all(pendingWaitUntil)

    expect(mail.sent).toHaveLength(1)
    expect(storedRows()[0]?.metadata?.operatorAlert).toMatchObject({ _tag: 'Delivered', attempts: 1 })
  })

  it('never fails POST when sendEmail throws, and retries via the scheduled sweep until delivered', async () => {
    mail.setMode('fail')

    const res = await postSiteFeedback({
      comment: 'The site report returned stale cached results.',
      toolId: 'site-indexing-report',
    })

    expect(res).toEqual({ ok: true })
    expect(mail.sent).toHaveLength(0)
    expect(storedRows()[0]?.metadata?.operatorAlert).toMatchObject({
      _tag: 'Owed',
      source: 'site',
      attempts: 1,
      lastError: 'Email Service unavailable',
    })

    // Before the 10-minute backoff elapses, a retry does not send.
    advanceClock(5 * MINUTE)
    const early = await attemptFeedbackOperatorAlert(
      { db: db as unknown as ReturnType<typeof useDrizzle>, send: mail.sendEmail },
      { feedbackId: storedRows()[0]!.id, now: new Date() },
    )
    expect(early).toEqual({ _tag: 'NotDue' })

    // Once due and mail recovers, the sweep delivers once and never again.
    mail.setMode('deliver')
    advanceClock(6 * MINUTE)
    const sweepResult = await feedbackOperatorAlertsTask.run({} as never) as { result: { selected: number, delivered: number } }
    expect(sweepResult.result).toMatchObject({ selected: 1, delivered: 1 })
    expect(mail.sent).toHaveLength(1)
    expect(storedRows()[0]?.metadata?.operatorAlert).toMatchObject({ _tag: 'Delivered', attempts: 2 })

    advanceClock(30 * MINUTE)
    await feedbackOperatorAlertsTask.run({} as never)
    expect(mail.sent).toHaveLength(1)
  })

  it('prevents double-sends when two dispatchers race the same owed row via atomic CAS', async () => {
    const [inserted] = await db.insert(schema.feedback).values({
      path: '/tools/google-indexing-checker',
      comment: 'Concurrent race test for operator alert delivery.',
      metadata: {
        source: 'tool-feedback',
        operatorAlert: owedFeedbackOperatorAlert('site', new Date()),
      },
    }).returning({ id: schema.feedback.feedbackId })

    const now = new Date()
    const [first, second] = await Promise.all([
      attemptFeedbackOperatorAlert({ db: db as unknown as ReturnType<typeof useDrizzle>, send: mail.sendEmail }, { feedbackId: inserted!.id, now }),
      attemptFeedbackOperatorAlert({ db: db as unknown as ReturnType<typeof useDrizzle>, send: mail.sendEmail }, { feedbackId: inserted!.id, now }),
    ])

    expect([first._tag, second._tag].sort()).toEqual(['Delivered', 'NotOwed'])
    expect(mail.sent).toHaveLength(1)
  })

  it('pages overdue alerts at most once per day with exponential backoff, then stops once delivered', async () => {
    mail.setMode('fail')
    await postSiteFeedback({ comment: 'Report stayed stuck while email service was down.', toolId: 'google-indexing-checker' })
    const feedbackId = storedRows()[0]!.id

    const pages = () => logs.filter(entry => entry.name === 'feedback.operator_alert_overdue')

    // Tick every 2 hours across 10 days.
    for (let i = 0; i < 120; i++) {
      advanceClock(2 * 60 * MINUTE)
      await processDueFeedbackOperatorAlerts({
        db: db as unknown as ReturnType<typeof useDrizzle>,
        now: new Date(),
        send: mail.sendEmail,
      })
    }

    expect(pages().length).toBeGreaterThan(0)
    expect(pages()[0]?.ctx).toMatchObject({ feedbackId })
    const pageTimes = pages().map(entry => entry.at)
    for (let i = 1; i < pageTimes.length; i++)
      expect(pageTimes[i]! - pageTimes[i - 1]!).toBeGreaterThanOrEqual(MAX_RETRY_DELAY_MS)

    // Provider recovers -> delivers and stops paging.
    mail.setMode('deliver')
    advanceClock(25 * 60 * MINUTE)
    await processDueFeedbackOperatorAlerts({
      db: db as unknown as ReturnType<typeof useDrizzle>,
      now: new Date(),
      send: mail.sendEmail,
    })
    expect(mail.sent).toHaveLength(1)

    const pagesAtDelivery = pages().length
    advanceClock(25 * 60 * MINUTE)
    await processDueFeedbackOperatorAlerts({
      db: db as unknown as ReturnType<typeof useDrizzle>,
      now: new Date(),
      send: mail.sendEmail,
    })
    expect(pages()).toHaveLength(pagesAtDelivery)
    expect(mail.sent).toHaveLength(1)
  })

  it('skips malformed JSON rows and deeply nested anonymous context without failing the sweep', async () => {
    mail.setMode('fail')
    const unixNow = Math.floor(Date.now() / 1000)
    sqlite.prepare('INSERT INTO feedback (path, comment, metadata, created_at, status) VALUES (?, ?, ?, ?, ?)').run(
      '/guides/broken',
      'Corrupted row metadata',
      'not valid json',
      unixNow,
      'new',
    )
    const unreadableId = (sqlite.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }).id

    await postSiteFeedback({
      comment: 'Deeply nested context should be truncated safely.',
      toolId: 'google-indexing-checker',
      context: nested(1200),
    })
    await postSiteFeedback({
      comment: 'Normal report beside the malformed row.',
      toolId: 'bulk-indexing-checker',
    })

    // Legacy row without an operatorAlert marker is never selected.
    await db.insert(schema.feedback).values({
      path: '/tools/google-indexing-checker',
      comment: 'Legacy row before operator alert tracking existed.',
      metadata: { source: 'tool-feedback' },
    })

    expect(await countUnreadableFeedbackRows(db as unknown as ReturnType<typeof useDrizzle>)).toBe(1)
    expect(await attemptFeedbackOperatorAlert(
      { db: db as unknown as ReturnType<typeof useDrizzle>, send: mail.sendEmail },
      { feedbackId: unreadableId, now: new Date() },
    )).toEqual({ _tag: 'NotOwed' })

    mail.setMode('deliver')
    advanceClock(15 * MINUTE)
    const dueIds = await selectDueFeedbackAlerts(db as unknown as ReturnType<typeof useDrizzle>, new Date())
    expect(dueIds).toHaveLength(2)

    const report = await processDueFeedbackOperatorAlerts({
      db: db as unknown as ReturnType<typeof useDrizzle>,
      now: new Date(),
      send: mail.sendEmail,
    })
    expect(report).toEqual({
      selected: 2,
      delivered: 2,
      retrying: 0,
      skipped: 0,
      unreadable: 1,
    })
    expect(mail.sent).toHaveLength(2)
    expect(logs.filter(entry => entry.name === 'feedback.operator_alert_unreadable_rows')).toHaveLength(1)
  })

  it('returns feedbackId on thumbs POST, updates metadata.reason on matching recent thumbs-down without duplicating or emailing', async () => {
    const first = await postSiteThumbs({
      thumbs: 'down',
      toolId: 'google-indexing-checker',
      context: { hasError: false, durationMs: 410 },
    })

    expect(first).toEqual({
      feedbackId: expect.any(Number),
      thumbs: 'down',
      stats: { up: 0, down: 1 },
    })
    expect(mail.sent).toHaveLength(0)

    const updated = await postSiteThumbs({
      thumbs: 'down',
      toolId: 'google-indexing-checker',
      feedbackId: first.feedbackId,
      reason: 'wrong-result',
    })

    expect(updated).toEqual({
      feedbackId: first.feedbackId,
      thumbs: 'down',
      stats: { up: 0, down: 1 },
    })
    expect(mail.sent).toHaveLength(0)

    const rows = storedRows()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      id: first.feedbackId,
      path: '/tools/google-indexing-checker',
      metadata: {
        source: 'tool-feedback',
        toolId: 'google-indexing-checker',
        reason: 'wrong-result',
        context: { hasError: false, durationMs: 410 },
      },
    })
  })

  it('refuses reason updates for mismatched path, thumbs-up rows, or stale rows without inserting duplicates', async () => {
    const up = await postSiteThumbs({ thumbs: 'up', toolId: 'google-indexing-checker' })
    const down = await postSiteThumbs({ thumbs: 'down', toolId: 'google-indexing-checker' })

    // Wrong path does not mutate the row or insert a duplicate.
    await postSiteThumbs({
      thumbs: 'down',
      toolId: 'bulk-indexing-checker',
      feedbackId: down.feedbackId,
      reason: 'too-slow',
    })
    // Thumbs-up row cannot be annotated with a thumbs-down reason.
    await postSiteThumbs({
      thumbs: 'down',
      toolId: 'google-indexing-checker',
      feedbackId: up.feedbackId,
      reason: 'failed-to-load',
    })
    // Stale row (>30 minutes old) cannot be retroactively mutated.
    advanceClock(31 * MINUTE)
    await postSiteThumbs({
      thumbs: 'down',
      toolId: 'google-indexing-checker',
      feedbackId: down.feedbackId,
      reason: 'missing-feature',
    })

    const rows = storedRows()
    expect(rows).toHaveLength(2)
    expect(rows[0]?.metadata).not.toHaveProperty('reason')
    expect(rows[1]?.metadata).not.toHaveProperty('reason')
    expect(mail.sent).toHaveLength(0)
  })

  it('normalizes trailing-slash referer paths and includes structured reason in site feedback operator emails', async () => {
    const thumbRes = await postSiteThumbs(
      { thumbs: 'up' },
      { referer: 'https://requestindexing.com/guides/indexnow-setup/?ref=docs' },
    )
    expect(thumbRes.stats).toEqual({ up: 1, down: 0 })

    await postSiteFeedback(
      { comment: 'The IndexNow verification step has a broken link.', reason: 'wrong-result' },
      { referer: 'https://requestindexing.com/guides/indexnow-setup///' },
    )

    const rows = storedRows()
    expect(rows.map(r => r.path)).toEqual(['/guides/indexnow-setup', '/guides/indexnow-setup'])
    expect(rows[1]?.metadata).toMatchObject({ reason: 'wrong-result' })
    expect(mail.sent).toHaveLength(1)
    expect(mail.sent[0]!.subject).toBe('Request Indexing site feedback: /guides/indexnow-setup')
    expect(mail.sent[0]!.textBody).toContain('Reason: wrong-result')
  })
})
