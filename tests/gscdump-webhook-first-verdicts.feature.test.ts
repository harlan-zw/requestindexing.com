// `site.indexing.ready` against a migrated D1. The webhook only records the
// first-verdicts email for the Site; the 10-minute `email:process-drips` task
// reads Google's verdicts and sends it. A repeated delivery records nothing new.

import type { DatabaseSync } from 'node:sqlite'
import { signWebhookPayload, WEBHOOK_SIGNATURE_HEADER } from '@gscdump/sdk/webhook'
import { createApp, createError, defineEventHandler, getHeader, getRequestURL, readRawBody, toWebHandler } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { sites } from '~~/layers/core/server/db/schema'
import gscdumpWebhook from '~~/layers/pro-gsc/server/api/webhooks/gscdump.post'
import { migratedDatabase, proDatabase } from '~~/tests/support/migrated-d1'
import { createUserWithPersonalTeam } from '#layers/pro-saas/server/utils/create-user-with-personal-team'

vi.hoisted(() => {
  // Nitro auto-imports this, and the route calls it as its module loads.
  vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
})

const emailMock = vi.hoisted(() => ({
  sendEmail: vi.fn(async () => ({ _tag: 'Sent' as const })),
}))

vi.mock('~~/layers/core/server/utils/email', () => ({ sendEmail: emailMock.sendEmail }))
vi.mock('#domain-events/server', () => ({ dispatchEvent: vi.fn(async () => undefined) }))
vi.mock('#layers/pro-gsc/server/utils/reconcile-gscdump-onboarding', () => ({ scheduleGscdumpOnboardingReconcile: vi.fn() }))

const SECRET = 'whsec_test_secret'
const GSCDUMP_SITE_ID = 's_studio'

type ProDatabase = Parameters<typeof createUserWithPersonalTeam>[0]

let sqlite: DatabaseSync
let db: ProDatabase
let onboardingDripEnabled: boolean

function memoryStorage() {
  const items = new Map<string, unknown>()
  return {
    hasItem: async (key: string) => items.has(key),
    setItem: async (key: string, value: unknown) => {
      items.set(key, value)
    },
    removeItem: async (key: string) => {
      items.delete(key)
    },
  }
}

async function teamOf(name: string, gscdumpUserId: string): Promise<number> {
  const email = `${name.toLowerCase()}@agency-example.com`
  const created = await createUserWithPersonalTeam(
    db,
    { name, email, avatar: '', lastLogin: 1, sub: `sub-${name}` },
    { provider: 'google', providerUserId: `sub-${name}`, email, emailVerified: true, displayName: name },
  )
  sqlite.prepare('UPDATE users SET gscdump_user_id = ? WHERE user_id = ?').run(gscdumpUserId, created.user.userId)
  return created.team.teamId
}

async function linkedSite(teamId: number): Promise<string> {
  const [site] = await db.insert(sites)
    .values({ teamId, property: 'sc-domain:studio-example.de', domain: 'studio-example.de', active: true, gscdumpSiteId: GSCDUMP_SITE_ID, gscdumpSyncStatus: 'syncing' })
    .returning({ id: sites.id })
  return site!.id
}

function indexingReady(deliveryId: string, data: Record<string, unknown> = {}) {
  return {
    contractVersion: '2026-05-11',
    deliveryId,
    event: 'site.indexing.ready',
    partnerId: 'p_pQ08s6DcmQomMD',
    userId: 'u_owner',
    siteId: GSCDUMP_SITE_ID,
    externalUserId: null,
    externalSiteId: null,
    lifecycleRevision: 1,
    occurredAt: '2026-12-01T00:00:00.000Z',
    data: { siteId: GSCDUMP_SITE_ID, siteUrl: 'sc-domain:studio-example.de', totalUrls: 10, indexedCount: 6, notIndexedCount: 4, errorCount: 0, ...data },
  }
}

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

function verdictRows() {
  return sqlite.prepare('SELECT u.email AS email, d.sequence AS sequence, d.status AS status FROM drip_emails d JOIN users u ON u.user_id = d.user_id ORDER BY d.sequence').all()
}

beforeEach(() => {
  sqlite = migratedDatabase()
  db = proDatabase(sqlite) as unknown as ProDatabase
  emailMock.sendEmail.mockReset().mockResolvedValue({ _tag: 'Sent' as const })
  onboardingDripEnabled = true
  const storage = memoryStorage()
  vi.stubGlobal('useDrizzle', () => db)
  vi.stubGlobal('useStorage', () => storage)
  vi.stubGlobal('useRuntimeConfig', () => ({ gscdump: { webhookSecret: SECRET }, onboardingDripEnabled, public: { baseUrl: 'https://requestindexing.com' } }))
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('readRawBody', readRawBody)
  vi.stubGlobal('getHeader', getHeader)
  vi.stubGlobal('getRequestURL', getRequestURL)
})

describe('site.indexing.ready', () => {
  it('records one first-verdicts email for the Site and sends nothing inline', async () => {
    const siteId = await linkedSite(await teamOf('Owner', 'u_owner'))

    const response = await deliver(indexingReady('whd_11111111-1111-4111-8111-111111111111'))

    expect(response.status).toBe(200)
    expect(verdictRows()).toEqual([{ email: 'owner@agency-example.com', sequence: `first-verdicts:${siteId}`, status: 'active' }])
    expect(emailMock.sendEmail).not.toHaveBeenCalled()
  })

  it('records nothing new when gscdump sends site.indexing.ready again', async () => {
    const siteId = await linkedSite(await teamOf('Owner', 'u_owner'))

    await deliver(indexingReady('whd_11111111-1111-4111-8111-111111111111'))
    const repeat = await deliver(indexingReady('whd_22222222-2222-4222-8222-222222222222'))

    expect(repeat.status).toBe(200)
    expect(verdictRows()).toEqual([{ email: 'owner@agency-example.com', sequence: `first-verdicts:${siteId}`, status: 'active' }])
  })

  it('records nothing while the rollup has no inspected URL', async () => {
    await linkedSite(await teamOf('Owner', 'u_owner'))

    await deliver(indexingReady('whd_33333333-3333-4333-8333-333333333333', { totalUrls: 0, indexedCount: 0, notIndexedCount: 0 }))

    expect(verdictRows()).toEqual([])
  })

  it('records nothing while NUXT_ONBOARDING_DRIP_ENABLED is false', async () => {
    onboardingDripEnabled = false
    await linkedSite(await teamOf('Owner', 'u_owner'))

    await deliver(indexingReady('whd_44444444-4444-4444-8444-444444444444'))

    expect(verdictRows()).toEqual([])
  })

  it('records nothing for site.analytics.ready', async () => {
    await linkedSite(await teamOf('Owner', 'u_owner'))

    await deliver({ ...indexingReady('whd_55555555-5555-4555-8555-555555555555'), event: 'site.analytics.ready' })

    expect(verdictRows()).toEqual([])
  })

  it('records the email only for the Site in the delivery user\'s Team', async () => {
    const ownerSite = await linkedSite(await teamOf('Owner', 'u_owner'))
    await linkedSite(await teamOf('Agency', 'u_agency'))

    await deliver(indexingReady('whd_66666666-6666-4666-8666-666666666666'))

    expect(verdictRows()).toEqual([{ email: 'owner@agency-example.com', sequence: `first-verdicts:${ownerSite}`, status: 'active' }])
  })
})
