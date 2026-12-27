import type { H3Event } from 'h3'
import type { DatabaseSync } from 'node:sqlite'
import type { Caller } from '../layers/pro-saas/shared/caller'
import { createError, defineEventHandler } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { migratedSqlite, proDatabase, seedMembership, seedSite, seedUser, siteRow } from './utils/pro-database'

// Linking and unlinking Search Console change a Site for the whole team, and
// unlink deletes the gscdump property with the partner key. A viewer reads;
// only a role with `write-data` may do either, as on nuxtseo.com.
const h = vi.hoisted(() => ({
  requireCaller: vi.fn(),
  deleteSite: vi.fn(async () => ({ deleted: true })),
  autoLinkGsc: vi.fn(async () => ({ _tag: 'Linked' as const, gscdumpSiteId: 'gsd_new' })),
  db: null as unknown,
}))

vi.mock('#layers/pro-saas/server/utils/get-caller', () => ({
  getCaller: h.requireCaller,
  requireCaller: h.requireCaller,
}))

vi.stubGlobal('defineEventHandler', defineEventHandler)
vi.stubGlobal('createError', createError)
vi.stubGlobal('setResponseHeader', vi.fn())
vi.stubGlobal('useDrizzle', () => h.db)
vi.stubGlobal('readBody', async (event: { body: unknown }) => event.body)
vi.stubGlobal('getRouterParam', (event: { params: Record<string, string> }, name: string) => event.params[name])
vi.stubGlobal('useGscdumpClient', () => ({ deleteSite: h.deleteSite, getRegisteredHostIdentity: async (siteId: string) => ({ identity: { siteId, requestedUrl: 'https://a.example', userId: 'u_owner', teamId: 't_owner' } }) }))
vi.stubGlobal('autoLinkGsc', h.autoLinkGsc)
vi.stubGlobal('waitForReadyGscdumpUser', async (gscdumpUserId: string) => ({ _tag: 'ReadyGscdumpUser', gscdumpUserId }))

let sqlite: DatabaseSync

function memberOf(userId: number, teamId: number, role: 'admin' | 'editor' | 'viewer'): Caller {
  return {
    user: { id: userId, email: null, name: null, avatarUrl: null, providers: ['google'], createdAt: null },
    memberships: [{ teamId, teamName: `team-${teamId}`, role, isOwner: false, isPersonal: false, firstVisitDismissedAt: null }],
    currentTeamId: teamId,
    isAdmin: false,
  }
}

function siteEvent(body?: unknown): H3Event {
  return { context: {}, params: { id: 's_site-a' }, body } as unknown as H3Event
}

// The routes read Nitro auto-imports at module load, so they load after the stubs.
async function unlink() {
  const { default: handler } = await import('../layers/pro-gsc/server/api/pro/sites/[id]/unlink-gsc.delete')
  return handler(siteEvent())
}

async function link(gscSiteUrl = 'sc-domain:a.example') {
  const { default: handler } = await import('../layers/pro-gsc/server/api/pro/sites/[id]/link-gsc.post')
  return handler(siteEvent({ gscSiteUrl }))
}

beforeEach(() => {
  vi.clearAllMocks()
  sqlite = migratedSqlite()
  h.db = proDatabase(sqlite)
  seedUser(sqlite, 1)
  seedUser(sqlite, 2)
  sqlite.exec('UPDATE users SET gscdump_user_id = \'u_owner\'')
  sqlite.prepare('UPDATE users SET gscdump_user_id = \'gd-2\' WHERE user_id = 2').run()
  seedSite(sqlite, { id: 'site-a', teamId: 1, domain: 'a.example', gscdumpSiteId: 'gsd_a' })
})

describe('dELETE /api/pro/sites/:id/unlink-gsc', () => {
  it('refuses a viewer and leaves the gscdump property alone', async () => {
    seedMembership(sqlite, 1, 2, 'viewer')
    h.requireCaller.mockResolvedValue(memberOf(2, 1, 'viewer'))

    await expect(unlink()).rejects.toMatchObject({ statusCode: 403 })
    expect(h.deleteSite).not.toHaveBeenCalled()
    expect(siteRow(sqlite, 'site-a').gscdump_site_id).toBe('gsd_a')
  })

  it('lets an editor unlink', async () => {
    seedMembership(sqlite, 1, 2, 'editor')
    h.requireCaller.mockResolvedValue(memberOf(2, 1, 'editor'))

    await expect(unlink()).resolves.toMatchObject({ success: true })
    expect(h.deleteSite).toHaveBeenCalledWith('gsd_a')
    expect(siteRow(sqlite, 'site-a').gscdump_site_id).toBeNull()
  })
})

describe('pOST /api/pro/sites/:id/link-gsc', () => {
  it('refuses a viewer before it links anything', async () => {
    seedMembership(sqlite, 1, 2, 'viewer')
    h.requireCaller.mockResolvedValue(memberOf(2, 1, 'viewer'))

    await expect(link()).rejects.toMatchObject({ statusCode: 403 })
    expect(h.autoLinkGsc).not.toHaveBeenCalled()
  })

  it('lets an editor link', async () => {
    seedMembership(sqlite, 1, 2, 'editor')
    h.requireCaller.mockResolvedValue(memberOf(2, 1, 'editor'))

    await expect(link()).resolves.toMatchObject({ success: true, gscdumpSiteId: 'gsd_new' })
  })

  it('refuses a folder URL-prefix property before calling autoLinkGsc', async () => {
    seedMembership(sqlite, 1, 2, 'editor')
    h.requireCaller.mockResolvedValue(memberOf(2, 1, 'editor'))

    await expect(link('https://a.example/blog/')).rejects.toMatchObject({
      statusCode: 400,
      data: { details: { reason: 'folder_property' } },
    })
    expect(h.autoLinkGsc).not.toHaveBeenCalled()
  })

  it.each(['sc-domain:other.example', 'https://other.example/'])('refuses an unrelated host property for a Shared Team: %s', async (gscSiteUrl) => {
    seedMembership(sqlite, 1, 2, 'editor')
    h.requireCaller.mockResolvedValue(memberOf(2, 1, 'editor'))

    await expect(link(gscSiteUrl)).rejects.toMatchObject({
      statusCode: 403,
      statusMessage: 'gsc_site_host_mismatch',
    })
    expect(h.autoLinkGsc).not.toHaveBeenCalled()
  })

  it('uses the saved Site host when a Shared Team links a covering Domain property', async () => {
    sqlite.prepare('UPDATE sites SET domain = ? WHERE id = ?').run('www.a.example', 'site-a')
    seedMembership(sqlite, 1, 2, 'editor')
    h.requireCaller.mockResolvedValue(memberOf(2, 1, 'editor'))

    await expect(link('sc-domain:a.example')).resolves.toMatchObject({
      success: true,
      gscdumpSiteId: 'gsd_new',
      gscdumpSiteUrl: 'www.a.example',
    })
    expect(h.autoLinkGsc).toHaveBeenCalledWith(expect.objectContaining({
      origin: 'www.a.example',
      preferredSiteUrl: 'sc-domain:a.example',
    }))
  })
})
