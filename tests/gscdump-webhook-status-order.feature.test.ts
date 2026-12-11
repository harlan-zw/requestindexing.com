// gscdump retries a delivery whose local work failed, and it can deliver events
// out of order. Each delivery keeps the `occurredAt` gscdump stamped when it was
// queued. The local status mirror applies a delivery only when it is no older
// than the last one it applied, so a late retry cannot undo a newer status.

import type { DatabaseSync } from 'node:sqlite'
import { signWebhookPayload, WEBHOOK_SIGNATURE_HEADER } from '@gscdump/sdk/webhook'
import { eq } from 'drizzle-orm'
import { createApp, createError, defineEventHandler, getHeader, getRequestURL, readRawBody, toWebHandler } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { sites } from '~~/layers/core/server/db/schema'
import { sendEmail } from '~~/layers/core/server/utils/email'
import gscdumpWebhook from '~~/layers/pro-gsc/server/api/webhooks/gscdump.post'
import { migratedDatabase, proDatabase } from '~~/tests/support/migrated-d1'
import { createUserWithPersonalTeam } from '#layers/pro-saas/server/utils/create-user-with-personal-team'

vi.hoisted(() => {
  vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
})

vi.mock('~~/layers/core/server/utils/email', () => ({ sendEmail: vi.fn() }))
vi.mock('#domain-events/server', () => ({ dispatchEvent: vi.fn(async () => undefined) }))
vi.mock('#layers/pro-gsc/server/utils/reconcile-gscdump-onboarding', () => ({ scheduleGscdumpOnboardingReconcile: vi.fn() }))

const SECRET = 'whsec_test_secret'
const GSCDUMP_SITE_ID = 's_studio'

type ProDatabase = Parameters<typeof createUserWithPersonalTeam>[0]

let sqlite: DatabaseSync
let db: ProDatabase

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

async function linkedSite(): Promise<string> {
  const email = 'studio@example.test'
  const created = await createUserWithPersonalTeam(
    db,
    { name: 'Studio', email, avatar: '', lastLogin: 1, sub: 'sub-studio' },
    { provider: 'google', providerUserId: 'sub-studio', email, emailVerified: true, displayName: 'Studio' },
  )
  sqlite.prepare('UPDATE users SET gscdump_user_id = ? WHERE user_id = ?').run('u_studio', created.user.userId)
  const [site] = await db.insert(sites)
    .values({ teamId: created.team.teamId, property: 'sc-domain:studio-example.de', domain: 'https://studio-example.de', active: true, gscdumpSiteId: GSCDUMP_SITE_ID, gscdumpSyncStatus: 'syncing' })
    .returning({ id: sites.id })
  return site!.id
}

async function syncedFlags(siteId: string) {
  const [row] = await db.select({ isSynced: sites.isSynced, lastSynced: sites.lastSynced }).from(sites).where(eq(sites.id, siteId))
  return row
}

async function syncStatus(siteId: string) {
  const [row] = await db.select({ status: sites.gscdumpSyncStatus }).from(sites).where(eq(sites.id, siteId))
  return row?.status
}

function envelope(deliveryId: string, event: string, occurredAt: string, data: Record<string, unknown>) {
  return {
    contractVersion: '2026-05-11',
    deliveryId,
    event,
    partnerId: 'p_pQ08s6DcmQomMD',
    userId: 'u_studio',
    siteId: GSCDUMP_SITE_ID,
    externalUserId: null,
    externalSiteId: null,
    lifecycleRevision: 4,
    occurredAt,
    data,
  }
}

const authFailed = (occurredAt: string) => envelope('whd_11111111-1111-4111-8111-111111111111', 'site.auth.failed', occurredAt, { siteUrl: 'sc-domain:studio-example.de' })
const analyticsReady = (occurredAt: string) => envelope('whd_22222222-2222-4222-8222-222222222222', 'site.analytics.ready', occurredAt, {})
const queued = (occurredAt: string) => envelope('whd_33333333-3333-4333-8333-333333333333', 'site.lifecycle.changed', occurredAt, { transition: 'analytics.queued' })

async function deliver(body: Record<string, unknown>) {
  const app = createApp()
  app.use('/api/webhooks/gscdump', defineEventHandler(gscdumpWebhook))
  const raw = JSON.stringify(body)
  const response = await toWebHandler(app)(new Request('https://requestindexing.com/api/webhooks/gscdump', {
    method: 'POST',
    headers: { 'content-type': 'application/json', [WEBHOOK_SIGNATURE_HEADER]: await signWebhookPayload(raw, SECRET) },
    body: raw,
  }))
  return { status: response.status, body: await response.json() }
}

beforeEach(() => {
  sqlite = migratedDatabase()
  db = proDatabase(sqlite) as unknown as ProDatabase
  vi.mocked(sendEmail).mockReset()
  vi.mocked(sendEmail).mockResolvedValue({ _tag: 'Sent' })
  const storage = memoryStorage()
  vi.stubGlobal('useDrizzle', () => db)
  vi.stubGlobal('useStorage', () => storage)
  vi.stubGlobal('useRuntimeConfig', () => ({ gscdump: { webhookSecret: SECRET }, public: { baseUrl: 'https://requestindexing.com' } }))
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('readRawBody', readRawBody)
  vi.stubGlobal('getHeader', getHeader)
  vi.stubGlobal('getRequestURL', getRequestURL)
})

describe('the webhook status mirror', () => {
  it('keeps a recovered Site synced when gscdump retries an older access failure', async () => {
    const siteId = await linkedSite()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(sendEmail).mockRejectedValueOnce(new Error('Email Service unavailable'))

    expect((await deliver(authFailed('2026-12-01T00:00:00.000Z'))).status).toBe(500)
    error.mockRestore()
    expect(await syncStatus(siteId)).toBe('error')

    expect((await deliver(analyticsReady('2026-12-01T00:05:00.000Z'))).status).toBe(200)
    expect(await syncStatus(siteId)).toBe('synced')

    const retry = await deliver(authFailed('2026-12-01T00:00:00.000Z'))

    expect(retry.status).toBe(200)
    expect(sendEmail).toHaveBeenCalledTimes(2)
    expect(await syncStatus(siteId)).toBe('synced')
  })

  it('ignores a delivery older than the status it already applied', async () => {
    const siteId = await linkedSite()

    await deliver(analyticsReady('2026-12-01T00:05:00.000Z'))
    await deliver(queued('2026-12-01T00:01:00.000Z'))

    expect(await syncStatus(siteId)).toBe('synced')
  })

  it('records a late sync completion without undoing a newer status', async () => {
    const siteId = await linkedSite()

    await deliver(authFailed('2026-12-01T00:05:00.000Z'))
    await deliver(analyticsReady('2026-12-01T00:01:00.000Z'))

    expect(await syncStatus(siteId)).toBe('error')
    expect(await syncedFlags(siteId)).toMatchObject({ isSynced: true, lastSynced: expect.any(Number) })
  })

  it('applies a delivery with the same time as the last one', async () => {
    const siteId = await linkedSite()

    await deliver(analyticsReady('2026-12-01T00:05:00.000Z'))
    await deliver(queued('2026-12-01T00:05:00.000Z'))

    expect(await syncStatus(siteId)).toBe('syncing')
  })
})
