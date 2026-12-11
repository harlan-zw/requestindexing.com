// gscdump holds a Site for its size before the first import. The held Site
// never reaches `analytics.ready`, so the hold is the last lifecycle change
// this app hears about (gscdump.com #2002). Before this delivery was read, the
// local mirror kept `syncing` forever.
//
// The mirror keeps the status gscdump parks a held Site in, never the hold
// itself: GLOSSARY.md "Held" reads the hold live from the lifecycle.

import type { DatabaseSync } from 'node:sqlite'
import { signWebhookPayload, WEBHOOK_SIGNATURE_HEADER } from '@gscdump/sdk/webhook'
import { eq } from 'drizzle-orm'
import { createApp, createError, defineEventHandler, getHeader, getRequestURL, readRawBody, toWebHandler } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { sites } from '~~/layers/core/server/db/schema'
import gscdumpWebhook from '~~/layers/pro-gsc/server/api/webhooks/gscdump.post'
import { migratedDatabase, proDatabase } from '~~/tests/support/migrated-d1'
import { scheduleGscdumpOnboardingReconcile } from '#layers/pro-gsc/server/utils/reconcile-gscdump-onboarding'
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
    hasItem: async (key: string) => items.has(key),
    setItem: async (key: string, value: unknown) => {
      items.set(key, value)
    },
    removeItem: async (key: string) => {
      items.delete(key)
    },
  }
}

async function heldSite(): Promise<string> {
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

async function syncStatus(siteId: string) {
  const [row] = await db.select({ status: sites.gscdumpSyncStatus }).from(sites).where(eq(sites.id, siteId))
  return row?.status
}

function lifecycleChanged(deliveryId: string, data: Record<string, unknown>) {
  return {
    contractVersion: '2026-05-11',
    deliveryId,
    event: 'site.lifecycle.changed',
    partnerId: 'p_pQ08s6DcmQomMD',
    userId: 'u_studio',
    siteId: GSCDUMP_SITE_ID,
    externalUserId: null,
    externalSiteId: null,
    lifecycleRevision: 4,
    occurredAt: '2026-11-26T00:00:00.000Z',
    data,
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

beforeEach(() => {
  sqlite = migratedDatabase()
  db = proDatabase(sqlite) as unknown as ProDatabase
  vi.mocked(scheduleGscdumpOnboardingReconcile).mockReset()
  const storage = memoryStorage()
  vi.stubGlobal('useDrizzle', () => db)
  vi.stubGlobal('useStorage', () => storage)
  vi.stubGlobal('useRuntimeConfig', () => ({ gscdump: { webhookSecret: SECRET }, public: { baseUrl: 'https://requestindexing.com' } }))
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('readRawBody', readRawBody)
  vi.stubGlobal('getHeader', getHeader)
  vi.stubGlobal('getRequestURL', getRequestURL)
})

describe('a held Site webhook', () => {
  it('stops the mirror claiming syncing and re-reads the lifecycle', async () => {
    const siteId = await heldSite()

    const response = await deliver(lifecycleChanged('whd_77777777-7777-4777-8777-777777777777', {
      reason: 'site.held',
      transition: 'analytics.held',
      hold: 'size_limit',
    }))

    expect(response.status).toBe(200)
    expect(await syncStatus(siteId)).toBe('pending')
    expect(scheduleGscdumpOnboardingReconcile).toHaveBeenCalledOnce()
  })

  it('does not apply a repeated delivery twice', async () => {
    await heldSite()
    const held = lifecycleChanged('whd_88888888-8888-4888-8888-888888888888', { reason: 'site.held', transition: 'analytics.held', hold: 'size_pending' })

    await deliver(held)
    const repeated = await deliver(held)

    expect(repeated.body).toMatchObject({ ok: true, deduped: true })
    expect(scheduleGscdumpOnboardingReconcile).toHaveBeenCalledOnce()
  })
})
