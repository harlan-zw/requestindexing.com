import type { H3Event } from 'h3'
import type { ZodType } from 'zod'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { migratedDatabase, proDatabase } from '~~/tests/support/migrated-d1'
import feedbackResource from '../../admin/resources/feedback'
import proFeedbackResource from '../../admin/resources/pro-feedback'
import { feedback as feedbackTable } from '../../database/_surface'
import { feedbackTriageSet, listDashboardFeedbackHistory } from '../../utils/dashboard-feedback'
import feedback from './feedback.post'

interface Context { event: H3Event, db: ReturnType<typeof useDrizzle>, caller: { user: { id: number, email: string | null } }, team: { team: { teamId: number } }, body: unknown }
const sendEmailMock = vi.hoisted(() => vi.fn())
vi.mock('#layers/pro-saas/server/utils/handler', () => ({ defineProApiHandler: (options: { body: ZodType }, handle: (context: Context) => unknown) => (context: Context) => handle({ ...context, body: options.body.parse(context.body) }) }))
vi.mock('#layers/pro-gsc/server/utils/gscdump-browser-origin', () => ({ assertGscdumpBrowserUnsafeMethodOrigin: vi.fn() }))
vi.mock('~~/layers/core/server/utils/email', () => ({ sendEmail: sendEmailMock }))

let sqlite: ReturnType<typeof migratedDatabase>
let db: ReturnType<typeof proDatabase>
let pendingWaitUntil: Promise<unknown>[]
let observedQueries: string[]
let kvStore: Map<string, unknown>
async function send(body: unknown, email: string | null = '7@example.test', userId = 7) {
  return (feedback as unknown as (context: Context) => Promise<unknown>)({
    event: { waitUntil: (work: Promise<unknown>) => { pendingWaitUntil.push(work) } } as unknown as H3Event,
    db: db as unknown as ReturnType<typeof useDrizzle>,
    caller: { user: { id: userId, email } },
    team: { team: { teamId: 1 } },
    body,
  })
}
function rows() {
  return sqlite.prepare('SELECT path, thumb, comment, metadata, user_id FROM feedback ORDER BY feedback_id').all().map(row => ({ path: row.path, thumb: row.thumb, comment: row.comment, userId: row.user_id, metadata: JSON.parse(row.metadata as string) }))
}

beforeEach(() => {
  sqlite = migratedDatabase()
  observedQueries = []
  kvStore = new Map()
  vi.stubGlobal('useStorage', () => ({
    getItem: async (key: string) => kvStore.get(key) ?? null,
    setItem: async (key: string, value: unknown) => { kvStore.set(key, value) },
  }))
  db = proDatabase(sqlite, (statements) => {
    observedQueries.push(...statements.map(statement => statement.sql))
  })
  pendingWaitUntil = []
  sendEmailMock.mockReset().mockResolvedValue({ _tag: 'Sent' })
  sqlite.prepare('INSERT INTO teams (team_id, public_id, name) VALUES (?, ?, ?)').run(1, 'team-one', 'Team')
  sqlite.prepare('INSERT INTO users (user_id, public_id, name, email, avatar, last_login, sub, current_team_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(7, 'user-7', 'Test', '7@example.test', '', Date.now(), 'sub-7', 1)
})
afterEach(async () => {
  await Promise.allSettled(pendingWaitUntil)
  vi.unstubAllGlobals()
  sqlite.close()
})

it('stores a bug report with its diagnostics where the admin feedback resources read it and alerts the operator', async () => {
  expect(await send({ intent: 'bug', path: '/pro/dashboard/sites/s_1', comment: '  Chart is blank  ', siteId: 's_1', viewport: '390x844', clientErrors: ['TypeError: x'] })).toEqual({ _tag: 'Recorded' })
  await Promise.all(pendingWaitUntil)
  expect(rows()).toEqual([{
    path: '/pro/dashboard/sites/s_1',
    thumb: null,
    comment: 'Chart is blank',
    userId: 7,
    metadata: { source: 'dashboard-drawer', teamId: 1, intent: 'bug', siteId: 's_1', viewport: '390x844', clientErrors: ['TypeError: x'] },
  }])
  expect(sendEmailMock).toHaveBeenCalledWith(expect.objectContaining({
    to: 'harlan@harlanzw.com',
    replyTo: '7@example.test',
    subject: 'Request Indexing feedback: /pro/dashboard/sites/s_1',
  }))
})

it('sanitizes clientErrors server-side before storing metadata and alerting the operator', async () => {
  const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U'
  const nearLimit = `${'a'.repeat(480)} token=x`
  expect(await send({
    intent: 'bug',
    path: '/pro/dashboard/sites/s_1',
    comment: 'Sync error',
    clientErrors: [
      `GET https://requestindexing.com/api/pro/sites?token=secret123#frag failed for alice@example.com`,
      `Authorization: Bearer super-secret-value jwt=${jwt} keys gsc_live_123456 nsp_prod_abcdef sk_live_51ABC123 ghp_1234567890abcdef`,
      `api_key=mykey123 password=hunter2 cookie: sid=abc; csrf=def`,
      nearLimit,
    ],
  })).toEqual({ _tag: 'Recorded' })
  await Promise.all(pendingWaitUntil)

  const storedErrors = rows()[0]?.metadata.clientErrors as string[]
  expect(storedErrors).toHaveLength(4)
  expect(storedErrors[0]).toBe('GET https://requestindexing.com/api/pro/sites failed for [redacted]')
  expect(storedErrors[1]).toBe('Authorization: [redacted] jwt=[redacted] keys [redacted] [redacted] [redacted] [redacted]')
  expect(storedErrors[2]).toBe('api_key=[redacted] password=[redacted] cookie: [redacted]')
  expect(storedErrors[3]?.length).toBeLessThanOrEqual(500)

  const serialized = JSON.stringify(storedErrors)
  for (const leaked of ['secret123', '#frag', 'alice@example.com', 'super-secret-value', jwt, 'gsc_live_123456', 'nsp_prod_abcdef', 'sk_live_51ABC123', 'ghp_1234567890abcdef', 'mykey123', 'hunter2', 'sid=abc', 'csrf=def'])
    expect(serialized).not.toContain(leaked)

  const emailText = sendEmailMock.mock.calls[0]?.[0]?.textBody as string
  expect(emailText).toContain('GET https://requestindexing.com/api/pro/sites failed for [redacted]')
  expect(emailText).not.toContain('secret123')
  expect(emailText).not.toContain('super-secret-value')
  expect(emailText).not.toContain('alice@example.com')
})

it('uses caller.user.email directly without re-querying users', async () => {
  expect(await send({ intent: 'bug', path: '/pro/dashboard', comment: 'Identity email test' }, 'identity@example.test')).toEqual({ _tag: 'Recorded' })
  await Promise.all(pendingWaitUntil)
  expect(sendEmailMock).toHaveBeenCalledWith(expect.objectContaining({
    replyTo: 'identity@example.test',
  }))
  expect(observedQueries.some(sql => /\bfrom\s+"?users"?\b/i.test(sql))).toBe(false)

  sendEmailMock.mockClear()
  observedQueries = []
  expect(await send({ intent: 'bug', path: '/pro/dashboard', comment: 'No email test' }, null)).toEqual({ _tag: 'Recorded' })
  await Promise.all(pendingWaitUntil)
  expect(sendEmailMock).toHaveBeenCalledWith(expect.objectContaining({
    to: 'harlan@harlanzw.com',
  }))
  expect(sendEmailMock.mock.calls[0]?.[0]).not.toHaveProperty('replyTo')
  expect(observedQueries.some(sql => /\bfrom\s+"?users"?\b/i.test(sql))).toBe(false)
})

it('still records feedback when operator email delivery fails', async () => {
  sendEmailMock.mockRejectedValueOnce(new Error('Email Service unreachable'))
  expect(await send({ intent: 'improvement', path: '/pro/dashboard', comment: 'Add export' })).toEqual({ _tag: 'Recorded' })
  await expect(Promise.all(pendingWaitUntil)).resolves.toBeDefined()
  expect(rows()).toHaveLength(1)
})

it('maps the four faces onto the stored thumb and keeps the face in metadata', async () => {
  await send({ path: '/pro/dashboard', sentiment: 'love' })
  await send({ path: '/pro/dashboard', sentiment: 'sad', comment: 'Slow' })
  expect(rows().map(row => [row.thumb, row.comment, row.metadata.sentiment, row.metadata.intent])).toEqual([
    ['up', null, 'love', 'other'],
    ['down', 'Slow', 'sad', 'other'],
  ])
})

it('refuses a report the shell contract rejects and stores nothing', async () => {
  await expect(send({ intent: 'bug', path: '/pro/dashboard', comment: '   ' })).rejects.toThrow()
  await expect(send({ path: '/pro/dashboard' })).rejects.toThrow()
  await expect(send({ path: '', sentiment: 'happy' })).rejects.toThrow()
  await expect(send({ path: '/pro/dashboard', sentiment: 'meh' })).rejects.toThrow()
  expect(rows()).toEqual([])
})

it('answers Unavailable as a value when the write fails', async () => {
  sqlite.exec('DROP TABLE feedback')
  expect(await send({ path: '/pro/dashboard', sentiment: 'happy' })).toEqual({ _tag: 'Unavailable' })
})

it('lists the stored report in the admin Pro feedback and Feedback resources', async () => {
  await send({ intent: 'improvement', path: '/pro/dashboard', sentiment: 'happy', comment: 'Show the sitemap age' })
  const ctx = { db: db as never } as never
  const pro = await proFeedbackResource.index!(ctx, {} as never)
  const all = await feedbackResource.index!(ctx, {} as never)
  for (const listing of [pro, all]) {
    expect(listing.total).toBe(1)
    expect(listing.rows[0]).toMatchObject({ path: '/pro/dashboard', thumb: 'up', comment: 'Show the sitemap age', userId: 7 })
  }
})

it('returns only the account submissions with public resolutions and hides internal triage notes', async () => {
  sqlite.prepare('INSERT INTO users (user_id, public_id, name, email, avatar, last_login, sub, current_team_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(8, 'user-8', 'Other', '8@example.test', '', Date.now(), 'sub-8', 1)
  await send({ intent: 'bug', path: '/pro/dashboard/sites/s_1', comment: 'Blank chart' })
  await send({ intent: 'other', path: '/pro/dashboard', sentiment: 'happy', comment: 'Duplicate' })
  await (feedback as unknown as (context: Context) => Promise<unknown>)({
    event: {} as H3Event,
    db: db as unknown as ReturnType<typeof useDrizzle>,
    caller: { user: { id: 8, email: '8@example.test' } },
    team: { team: { teamId: 1 } },
    body: { path: '/pro/dashboard', sentiment: 'love', comment: 'Other user' },
  })

  const fixedAt = new Date('2026-11-22T12:00:00.000Z')
  const stored = sqlite.prepare('SELECT feedback_id, comment FROM feedback ORDER BY feedback_id').all() as Array<{ feedback_id: number, comment: string }>
  const firstId = stored.find(r => r.comment === 'Blank chart')!.feedback_id
  const secondId = stored.find(r => r.comment === 'Duplicate')!.feedback_id

  await db.update(feedbackTable)
    .set(feedbackTriageSet({
      status: 'fixed',
      triageNote: 'Private root cause',
      resolutionNote: 'Fixed the site-switch cache reset.',
      fixRef: '#42',
    }, fixedAt))
    .where(eq(feedbackTable.feedbackId, firstId))
  await db.update(feedbackTable)
    .set(feedbackTriageSet({
      status: 'ignored',
      triageNote: 'Private duplicate reason',
    }, fixedAt))
    .where(eq(feedbackTable.feedbackId, secondId))

  const history = await listDashboardFeedbackHistory(db as unknown as ReturnType<typeof useDrizzle>, 7)
  expect(history.hasMore).toBe(false)
  expect(history.items).toHaveLength(2)
  const fixedItem = history.items.find(item => item.comment === 'Blank chart')!
  const ignoredItem = history.items.find(item => item.comment === 'Duplicate')!
  expect(fixedItem).toMatchObject({
    id: String(firstId),
    intent: 'bug',
    resolution: 'fixed',
    resolutionNote: 'Fixed the site-switch cache reset.',
    resolvedAt: fixedAt.toISOString(),
  })
  expect(ignoredItem).toMatchObject({
    id: String(secondId),
    intent: 'other',
    sentiment: 'happy',
    resolution: 'closed',
    resolutionNote: null,
    resolvedAt: null,
  })
  for (const item of history.items) {
    expect(item).not.toHaveProperty('triageNote')
    expect(item).not.toHaveProperty('fixRef')
  }
})

it('rate-limits dashboard feedback atomically per user after 10 submissions in an hour', async () => {
  sqlite.prepare('INSERT INTO users (user_id, public_id, name, email, avatar, last_login, sub, current_team_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(8, 'user-8', 'Other', '8@example.test', '', Date.now(), 'sub-8', 1)
  for (let i = 0; i < 9; i++)
    expect(await send({ path: '/pro/dashboard', sentiment: 'happy', comment: `Note ${i}` })).toEqual({ _tag: 'Recorded' })

  const concurrent = await Promise.allSettled([
    send({ path: '/pro/dashboard', sentiment: 'happy', comment: 'Concurrent 10a' }),
    send({ path: '/pro/dashboard', sentiment: 'happy', comment: 'Concurrent 10b' }),
    send({ path: '/pro/dashboard', sentiment: 'happy', comment: 'Concurrent 10c' }),
  ])
  expect(concurrent.filter(r => r.status === 'fulfilled')).toHaveLength(1)
  expect(concurrent.filter(r => r.status === 'rejected')).toHaveLength(2)
  expect(rows()).toHaveLength(10)

  // Another user keeps their own hourly quota.
  expect(await send({ path: '/pro/dashboard', sentiment: 'love', comment: 'User 8 note' }, '8@example.test', 8)).toEqual({ _tag: 'Recorded' })
  expect(rows()).toHaveLength(11)
})

it('filters open triage queue without anonymous thumbs, supports fixed_unreplied, and returns consistent id on feedback.show', async () => {
  const ts = Math.floor(Date.parse('2026-11-28T00:00:00Z') / 1000)
  const insert = sqlite.prepare('INSERT INTO feedback (path, thumb, comment, metadata, user_id, status, created_at, fixed_at, replied_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
  insert.run('/tools/google-indexing-checker', 'up', null, JSON.stringify({ source: 'tool-feedback', toolId: 'google-indexing-checker' }), null, 'new', ts, null, null)
  insert.run('/blog/post', 'down', null, JSON.stringify({ source: 'site-feedback' }), null, 'new', ts, null, null)
  insert.run('/tools/google-indexing-checker', null, 'Broken link', JSON.stringify({ source: 'tool-feedback', toolId: 'google-indexing-checker' }), null, 'new', ts + 1, null, null)
  insert.run('/pro/dashboard/account/delete', 'down', null, JSON.stringify({ type: 'account_delete', reasons: ['price'] }), null, 'new', ts + 2, null, null)
  insert.run('/pro/dashboard', 'up', 'Signed-in report', JSON.stringify({ source: 'dashboard-drawer' }), 7, 'triaged', ts + 3, null, null)
  insert.run('/pro/dashboard', 'down', 'Fixed without reply', JSON.stringify({ source: 'dashboard-drawer' }), 7, 'fixed', ts + 4, ts + 5, null)
  insert.run('/pro/dashboard', 'down', 'Fixed and replied', JSON.stringify({ source: 'dashboard-drawer' }), 7, 'fixed', ts + 5, ts + 6, ts + 7)
  insert.run('/pro/dashboard', 'up', 'Closed note', JSON.stringify({ source: 'dashboard-drawer' }), 7, 'closed', ts + 6, null, null)

  const ctx = { db: db as never } as never

  const openListing = await proFeedbackResource.index!(ctx, { filters: { status: 'open' } } as never)
  expect(openListing.total).toBe(3)
  expect(openListing.rows.map(r => r.path)).toEqual([
    '/pro/dashboard',
    '/pro/dashboard/account/delete',
    '/tools/google-indexing-checker',
  ])

  const fixedUnreplied = await proFeedbackResource.index!(ctx, { filters: { status: 'fixed_unreplied' } } as never)
  expect(fixedUnreplied.total).toBe(1)
  expect(fixedUnreplied.rows[0]?.comment).toBe('Fixed without reply')

  const searchListing = await proFeedbackResource.index!(ctx, { search: 'Broken link' } as never)
  expect(searchListing.total).toBe(1)
  expect(searchListing.rows[0]?.comment).toBe('Broken link')

  const signedInId = openListing.rows[0]!.id
  const shown = await feedbackResource.show!(ctx, String(signedInId))
  expect(shown).toMatchObject({ id: signedInId, comment: 'Signed-in report', userId: 7 })
  expect(shown).not.toHaveProperty('feedbackId')
  expect(await feedbackResource.show!(ctx, '999999')).toBeNull()
})
