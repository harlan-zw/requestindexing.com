// Two switches, each with one job. NUXT_ONBOARDING_DRIP_ENABLED=false holds
// back the onboarding drip. NUXT_NOTIFICATIONS_ENABLED=false holds back the
// daily bulk sync. The Free allowance email always sends, with either switch on
// or off. The Cloudflare EMAIL binding is the one boundary faked here.
import type { DatabaseSync } from 'node:sqlite'
import { signWebhookPayload, WEBHOOK_SIGNATURE_HEADER } from '@gscdump/sdk/webhook'
import { createApp, createError, defineEventHandler, getHeader, getRequestURL, readRawBody, toWebHandler } from 'h3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sites, teamSites } from '~~/layers/core/server/db/schema'
import syncDaily from '~~/layers/core/server/tasks/sync-daily'
import { batchJobs } from '~~/layers/core/server/utils/event-service'
import gscdumpWebhook from '~~/layers/pro-gsc/server/api/webhooks/gscdump.post'
import { migratedDatabase, proDatabase } from '~~/tests/support/migrated-d1'
import enrolDripListener from '#layers/pro-saas/server/listeners/onboarding-completed-enrol-drip'
import processDrips from '#layers/pro-saas/server/tasks/email/process-drips'
import { createUserWithPersonalTeam } from '#layers/pro-saas/server/utils/create-user-with-personal-team'

const mail = vi.hoisted(() => {
  // Nitro auto-imports these, and the route and the task call them as their
  // modules load. They must exist before the imports above run.
  vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
  vi.stubGlobal('defineTask', (task: unknown) => task)

  const sent: Record<string, unknown>[] = []
  const binding = {
    send: async (message: Record<string, unknown>) => {
      sent.push(message)
      return { messageId: `m_${sent.length}` }
    },
  }
  // A test sets this false to run as a deployed Worker without the binding.
  return { sent, binding, bound: true }
})

vi.mock('~~/layers/core/server/utils/email-binding', () => ({ emailBinding: async () => mail.bound ? mail.binding : undefined }))
vi.mock('#domain-events/server', () => ({ dispatchEvent: vi.fn(async () => undefined) }))
vi.mock('~~/layers/core/server/utils/event-service', () => ({ batchJobs: vi.fn(async () => undefined) }))

const SECRET = 'whsec_test_secret'

type ProDatabase = Parameters<typeof createUserWithPersonalTeam>[0]

interface Switches {
  onboardingDripEnabled: boolean
  notificationsEnabled: boolean
}

function runtimeConfig(switches: Switches) {
  return {
    ...switches,
    gscdump: { webhookSecret: SECRET },
    serviceSigningSecret: 'a-signing-secret-at-least-32-characters-long',
    public: { baseUrl: 'https://requestindexing.com' },
  }
}

function memoryStorage() {
  const items = new Map<string, unknown>()
  return {
    getItem: async (key: string) => items.get(key) ?? null,
    hasItem: async (key: string) => items.has(key),
    setItem: async (key: string, value: unknown) => {
      items.set(key, value)
    },
    removeItem: async (key: string) => {
      items.delete(key)
    },
  }
}

let sqlite: DatabaseSync
let db: ProDatabase
let userId: number
let teamId: number

beforeEach(async () => {
  mail.sent.length = 0
  mail.bound = true
  vi.mocked(batchJobs).mockClear()
  sqlite = migratedDatabase()
  db = proDatabase(sqlite) as unknown as ProDatabase
  const created = await createUserWithPersonalTeam(
    db,
    { name: 'Ada', email: 'ada@example.test', avatar: '', lastLogin: 1, sub: 'sub-ada' },
    { provider: 'google', providerUserId: 'sub-ada', email: 'ada@example.test', emailVerified: true, displayName: 'Ada' },
  )
  userId = created.user.userId
  teamId = created.team.teamId
  sqlite.prepare('UPDATE users SET gscdump_user_id = ? WHERE user_id = ?').run('u_ada', userId)

  vi.stubGlobal('useDrizzle', () => db)
  // One store per test, so a delivery claim outlives its request like the KV store does.
  const storage = memoryStorage()
  vi.stubGlobal('useStorage', () => storage)
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('readRawBody', readRawBody)
  vi.stubGlobal('getHeader', getHeader)
  vi.stubGlobal('getRequestURL', getRequestURL)
})

const ONBOARDED_AT = new Date('2026-10-01T00:00:00.000Z')

// The listener and the task read the clock, so the test moves it: onboarding
// finishes, then the sender runs two hours later.
async function onboardThenRunDripTwoHoursLater() {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(ONBOARDED_AT)
  await enrolDripListener.handle({ event: { context: {} }, userId, teamId } as never, {} as never)
  vi.setSystemTime(new Date(ONBOARDED_AT.getTime() + 2 * 60 * 60 * 1000))
  await processDrips.run!({ context: {} } as never)
}

afterEach(() => {
  vi.useRealTimers()
})

async function deliver(envelope: Record<string, unknown>) {
  const app = createApp()
  app.use('/api/webhooks/gscdump', defineEventHandler(gscdumpWebhook))
  const raw = JSON.stringify(envelope)
  const response = await toWebHandler(app)(new Request('https://requestindexing.com/api/webhooks/gscdump', {
    method: 'POST',
    headers: { 'content-type': 'application/json', [WEBHOOK_SIGNATURE_HEADER]: await signWebhookPayload(raw, SECRET) },
    body: raw,
  }))
  return { status: response.status, body: await response.json() }
}

function allowanceNotice() {
  return {
    contractVersion: '2026-05-11',
    deliveryId: 'whd_22222222-2222-4222-8222-222222222222',
    event: 'user.allowance.notice',
    partnerId: 'p_pQ08s6DcmQomMD',
    userId: 'u_ada',
    externalUserId: null,
    lifecycleRevision: 1,
    occurredAt: '2026-10-20T00:00:00.000Z',
    data: { userId: 'u_ada', meter: 'sites', threshold: 100, used: 3, allowance: 3, period: '2026-10' },
  }
}

function dripRows() {
  return sqlite.prepare('SELECT step_index AS stepIndex, status FROM drip_emails').all()
}

describe('with the onboarding drip on and notifications off', () => {
  beforeEach(() => {
    vi.stubGlobal('useRuntimeConfig', () => runtimeConfig({ onboardingDripEnabled: true, notificationsEnabled: false }))
  })

  it('enrols the user and sends the first onboarding drip email, with a one-click unsubscribe', async () => {
    await db.insert(sites).values({ teamId, property: 'sc-domain:alpha.example', domain: 'alpha.example', active: true })
    await onboardThenRunDripTwoHoursLater()

    expect(dripRows()).toEqual([{ stepIndex: 1, status: 'active' }])
    expect(mail.sent).toEqual([expect.objectContaining({
      from: { email: 'harlan@requestindexing.com', name: 'Harlan from Request Indexing' },
      to: 'ada@example.test',
      subject: 'Why I built Request Indexing',
      headers: expect.objectContaining({ 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }),
    })])
  })

  it('queues no daily bulk sync', async () => {
    const result = await syncDaily.run!({ context: {} } as never)

    expect(result).toEqual({ result: [], skipped: 'notifications disabled' })
    expect(batchJobs).not.toHaveBeenCalled()
  })
})

describe('with the onboarding drip off and notifications on', () => {
  beforeEach(() => {
    vi.stubGlobal('useRuntimeConfig', () => runtimeConfig({ onboardingDripEnabled: false, notificationsEnabled: true }))
  })

  it('enrols no onboarding drip and sends no drip email', async () => {
    await onboardThenRunDripTwoHoursLater()

    expect(dripRows()).toEqual([])
    expect(mail.sent).toEqual([])
  })

  it('queues one sync for each active Site, keyed by its id', async () => {
    // The Google account behind a team_sites row is not under test here.
    sqlite.exec('PRAGMA foreign_keys = OFF')
    const [site] = await db.insert(sites).values({ teamId, property: 'sc-domain:example.com', active: true }).returning({ id: sites.id })
    await db.insert(teamSites).values({ teamId, siteId: site!.id, googleAccountId: 1 })

    await syncDaily.run!({ context: {} } as never)

    expect(vi.mocked(batchJobs).mock.calls.map(([, , job]) => job)).toEqual([
      { name: 'site/sync', siteId: site!.id, onFinish: { name: 'sites/sync-finished', payload: { siteId: site!.id } } },
    ])
  })
})

describe('with both switches off', () => {
  beforeEach(() => {
    vi.stubGlobal('useRuntimeConfig', () => runtimeConfig({ onboardingDripEnabled: false, notificationsEnabled: false }))
  })

  it('still sends the Free allowance email for a signed user.allowance.notice', async () => {
    const response = await deliver(allowanceNotice())

    expect(response).toEqual({ status: 200, body: { ok: true, notice: { _tag: 'Sent' } } })
    expect(mail.sent).toEqual([expect.objectContaining({
      from: { email: 'harlan@requestindexing.com', name: 'Harlan from Request Indexing' },
      to: 'ada@example.test',
      subject: 'Your Request Indexing account reached its Free allowance',
    })])
  })

  it('fails an allowance notice when the Worker has no EMAIL binding, and sends it on gscdump\'s retry', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    mail.bound = false
    const failed = await deliver(allowanceNotice())
    error.mockRestore()

    expect(failed.status).toBe(500)
    expect(mail.sent).toEqual([])

    mail.bound = true
    const retried = await deliver(allowanceNotice())

    expect(retried).toEqual({ status: 200, body: { ok: true, notice: { _tag: 'Sent' } } })
    expect(mail.sent).toHaveLength(1)
  })

  it('reports an allowance notice for an unknown gscdump user as not sent', async () => {
    const response = await deliver({ ...allowanceNotice(), userId: 'u_stranger', data: { ...allowanceNotice().data, userId: 'u_stranger' } })

    expect(response).toEqual({ status: 200, body: { ok: true, notice: { _tag: 'UnknownUser' } } })
    expect(mail.sent).toEqual([])
  })
})
