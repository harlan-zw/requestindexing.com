import type { DatabaseSync } from 'node:sqlite'
import type { AdminCtx } from '~~/layers/pro-saas/server/admin/admin-shell'
import { IncomingMessage } from 'node:http'
import { Socket } from 'node:net'
import { createError } from 'h3'
import { createHooks } from 'hookable'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { migratedDatabase, proDatabase } from '~~/tests/support/migrated-d1'
import { mockRequestEvent } from '../../../../../tests/support/mock-request-event'

let sqlite: DatabaseSync
let routeKey: string
let query: Record<string, unknown>

beforeEach(() => {
  sqlite = migratedDatabase()
  routeKey = 'pro-feedback'
  query = {}
  vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
  vi.stubGlobal('defineNitroPlugin', (plugin: unknown) => plugin)
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('getUserSession', vi.fn(async () => ({ user: { id: 1, email: 'harlan@harlanzw.com' }, secure: { accountPublicId: 'u_admin' } })))
  vi.stubGlobal('getRouterParam', () => routeKey)
  vi.stubGlobal('getQuery', () => query)
  vi.stubGlobal('useDrizzle', vi.fn(() => proDatabase(sqlite)))
  sqlite.exec(`INSERT INTO teams (team_id, public_id, name, personal_team) VALUES (1, 't_fixture', 'Fixture', 1);
    INSERT INTO users (user_id, public_id, name, email, avatar, last_login, sub, current_team_id)
    VALUES (1, 'u_admin', 'Admin', 'harlan@harlanzw.com', '', 1, 'google-1', 1), (7, 'u_seven', 'Ada', 'ada@example.test', '', 1, 'google-7', 1);
    INSERT INTO user_identities (user_id, provider, provider_user_id, email, display_name) VALUES (7, 'google', 'g-7', 'ada@example.test', 'Ada');
    INSERT INTO feedback (path, thumb, comment, metadata, user_id)
    VALUES ('/pro/dashboard', 'up', 'Show the sitemap age', '{"source":"dashboard-drawer","intent":"improvement","sentiment":"happy"}', 7);`)
})
afterEach(() => {
  sqlite.close()
  vi.unstubAllGlobals()
  vi.resetModules()
})

/** A Nitro app with the real pro-saas plugin listening on `admin:resources`. */
async function nitroAppWithResources() {
  const { requireAdminAuth, requireAdminOrApiKey } = await import('../../utils/admin')
  vi.stubGlobal('requireAdminAuth', requireAdminAuth)
  vi.stubGlobal('requireAdminOrApiKey', requireAdminOrApiKey)
  const nitroApp = { hooks: createHooks() }
  const plugin = (await import('~~/layers/pro-saas/server/plugins/admin-resources')).default as unknown as (app: typeof nitroApp) => void
  plugin(nitroApp)
  vi.stubGlobal('useNitroApp', () => nitroApp)
  return nitroApp
}

async function list(headers: Record<string, string> = {}) {
  await nitroAppWithResources()
  const handler = (await import('./resources/[key].get')).default as unknown as (event: ReturnType<typeof mockRequestEvent>) => Promise<{ rows: Array<Record<string, unknown>>, total: number, relations: { users: Record<string, { email: string }> } }>
  const request = new IncomingMessage(new Socket())
  request.headers = { host: 'requestindexing.com', ...headers }
  return handler(mockRequestEvent(request))
}

describe('admin resource route', () => {
  it('lists feedback reports for an admin through the pro-feedback resource', async () => {
    const result = await list()
    expect(result.total).toBe(1)
    expect(result.rows[0]).toMatchObject({ path: '/pro/dashboard', thumb: 'up', comment: 'Show the sitemap age', userId: 7, metadata: { intent: 'improvement' } })
    expect(result.relations.users['7']?.email).toBe('ada@example.test')
  })

  it('serves the feedback resource the same hook registered', async () => {
    routeKey = 'feedback'
    const result = await list()
    expect(result.rows.map(row => row.comment)).toEqual(['Show the sitemap age'])
  })

  it('refuses a non-admin before reading the database', async () => {
    vi.stubGlobal('getUserSession', vi.fn(async () => ({ user: { id: 7, email: 'ada@example.test' } })))
    await expect(list()).rejects.toMatchObject({ statusCode: 403 })
    expect(useDrizzle).not.toHaveBeenCalled()
  })

  it('refuses a signed-out request with 401 and allows a valid admin API key', async () => {
    vi.stubGlobal('getUserSession', vi.fn(async () => ({})))
    vi.stubGlobal('useRuntimeConfig', vi.fn(() => ({ adminApiKey: 'resource-admin-key' })))
    await expect(list()).rejects.toMatchObject({ statusCode: 401 })

    const result = await list({ 'x-admin-api-key': 'resource-admin-key' })
    expect(result.total).toBe(1)
  })

  it('answers 404 for a resource no layer registered', async () => {
    routeKey = 'nope'
    await expect(list()).rejects.toMatchObject({ statusCode: 404 })
  })

  it('refuses a malformed page before reading the database', async () => {
    vi.stubGlobal('useRuntimeConfig', vi.fn(() => ({ adminApiKey: 'resource-admin-key' })))
    query = { page: '0' }
    await expect(list({ 'x-admin-api-key': 'resource-admin-key' })).rejects.toMatchObject({ statusCode: 400 })
    expect(useDrizzle).not.toHaveBeenCalled()
  })
})

describe('admin Site resource', () => {
  beforeEach(() => {
    routeKey = 'sites'
    sqlite.exec(`INSERT INTO sites (id, public_id, team_id, property, domain, owner_id, created_at) VALUES
      ('site-a', 's_a', 1, 'sc-domain:alpha.test', 'https://zulu.test', 7, 100),
      ('site-b', 's_b', 1, 'https://bravo.test/', 'https://alpha.test', NULL, 200),
      ('site-c', 's_c', 1, 'sc-domain:charlie.test', NULL, NULL, 300);`)
  })

  it('lists Sites with numeric creator attribution and nullable domains', async () => {
    const result = await list()
    expect(result.total).toBe(3)
    expect(result.rows).toEqual([
      { id: 'site-c', property: 'sc-domain:charlie.test', domain: null, ownerId: null, createdAt: 300 },
      { id: 'site-b', property: 'https://bravo.test/', domain: 'https://alpha.test', ownerId: null, createdAt: 200 },
      { id: 'site-a', property: 'sc-domain:alpha.test', domain: 'https://zulu.test', ownerId: 7, createdAt: 100 },
    ])
    expect(result.relations.users).toEqual({ 7: { id: 7, email: 'ada@example.test' } })
  })

  it.each([
    ['sc-domain:charlie', 'site-c'],
    ['zulu.test', 'site-a'],
    ['missing.test', undefined],
  ])('searches property and domain for %s', async (search, id) => {
    query = { search }
    const result = await list()
    expect(result.rows.map(row => row.id)).toEqual(id ? [id] : [])
    expect(result.total).toBe(id ? 1 : 0)
  })

  it.each([
    ['property:asc', ['site-b', 'site-a', 'site-c']],
    ['property:desc', ['site-c', 'site-a', 'site-b']],
    ['domain:asc', ['site-c', 'site-b', 'site-a']],
    ['domain:desc', ['site-a', 'site-b', 'site-c']],
    ['createdAt:asc', ['site-a', 'site-b', 'site-c']],
    ['createdAt:desc', ['site-c', 'site-b', 'site-a']],
  ])('sorts Sites by %s', async (sort, ids) => {
    query = { sort }
    expect((await list()).rows.map(row => row.id)).toEqual(ids)
  })

  it('paginates without losing the total or inventing creator relations', async () => {
    query = { page: '2', perPage: '1' }
    const result = await list()
    expect(result.rows.map(row => row.id)).toEqual(['site-b'])
    expect(result.total).toBe(3)
    expect(result.relations.users).toEqual({})
  })

  it('reads Site details with the same schema and preserves missing rows', async () => {
    const resource = (await import('~~/layers/pro-saas/server/admin/resources/sites')).default
    const ctx: AdminCtx = {
      db: proDatabase(sqlite) as unknown as AdminCtx['db'],
      event: mockRequestEvent(new IncomingMessage(new Socket())),
      user: { id: '1', email: 'harlan@harlanzw.com' },
    }
    expect(await resource.show!(ctx, 'site-a')).toEqual({
      id: 'site-a',
      property: 'sc-domain:alpha.test',
      domain: 'https://zulu.test',
      ownerId: 7,
      createdAt: 100,
    })
    expect(await resource.show!(ctx, 'site-c')).toMatchObject({ id: 'site-c', domain: null, ownerId: null })
    expect(await resource.show!(ctx, 'missing')).toBeNull()
  })
})
