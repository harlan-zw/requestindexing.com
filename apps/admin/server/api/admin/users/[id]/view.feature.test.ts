import type { DatabaseSync } from 'node:sqlite'
import { IncomingMessage } from 'node:http'
import { Socket } from 'node:net'
import { drizzle } from 'drizzle-orm/d1'
import { createError } from 'h3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { migratedDatabase } from '~~/tests/support/migrated-d1'
import { ADMIN_VIEW_LIFETIME_MS } from '#layers/pro-saas/shared/admin-view-policy'
import { mockRequestEvent } from '../../../../../../../tests/support/mock-request-event'

let sqlite: DatabaseSync
const setUserSessionMock = vi.fn()

beforeEach(() => {
  sqlite = migratedDatabase()
  setUserSessionMock.mockReset().mockResolvedValue(undefined)
  vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
  vi.stubGlobal('getUserSession', async () => ({ user: { id: 1, email: 'harlan@harlanzw.com' } }))
  vi.stubGlobal('setUserSession', setUserSessionMock)
  vi.stubGlobal('createError', createError)

  const db = drizzle({
    prepare: (sql: string) => {
      const statement = sqlite.prepare(sql)
      const prepared = (params: unknown[] = []) => ({
        bind: (...values: unknown[]) => prepared(values),
        raw: async () => statement.all(...params as never[]).map(row => Object.values(row)),
      })
      return prepared()
    },
  } as unknown as D1Database)
  vi.stubGlobal('useDrizzle', vi.fn(() => db))

  sqlite.exec(`
    INSERT INTO teams (team_id, public_id, name, personal_team) VALUES (1, 't_admin', 'Admin', 1), (2, 't_user', 'Customer', 1);
    INSERT INTO users (user_id, public_id, name, email, avatar, last_login, sub, current_team_id, created_at)
    VALUES
      (1, 'u_admin', 'Harlan', 'harlan@harlanzw.com', '', 1, 'google-1', 1, '2026-11-01 00:00:00'),
      (2, 'u_cust', 'Ada', 'ada@example.test', 'https://example.test/a.png', 1, 'google-2', 2, '2026-11-02 00:00:00');
  `)
})

afterEach(() => {
  sqlite.close()
  vi.unstubAllGlobals()
})

async function startView(id: string) {
  const handler = (await import('./view.post')).default
  const request = new IncomingMessage(new Socket())
  request.method = 'POST'
  request.url = `/api/admin/users/${id}/view`
  const event = mockRequestEvent(request)
  event.context.params = { id }
  return handler(event)
}

describe('pOST /api/admin/users/[id]/view', () => {
  it('starts a sealed 10-minute read-only view for a non-admin user', async () => {
    const before = Date.now()
    const result = await startView('2')
    expect(result.userId).toBe(2)
    expect(result.expiresAt).toBeGreaterThanOrEqual(before + ADMIN_VIEW_LIFETIME_MS)
    expect(setUserSessionMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      user: expect.objectContaining({ id: 2, email: 'ada@example.test', currentTeamId: 2 }),
      readOnly: true,
      secure: {
        adminView: {
          actorEmail: 'harlan@harlanzw.com',
          targetUserId: 2,
          expiresAt: result.expiresAt,
        },
      },
    }))
  })

  it('refuses viewing another admin account', async () => {
    await expect(startView('1')).rejects.toMatchObject({ statusCode: 403 })
    expect(setUserSessionMock).not.toHaveBeenCalled()
  })

  it('refuses a non-admin caller or an active read-only admin view', async () => {
    vi.stubGlobal('getUserSession', async () => ({ user: { id: 2, email: 'ada@example.test' } }))
    await expect(startView('2')).rejects.toMatchObject({ statusCode: 403 })

    vi.stubGlobal('getUserSession', async () => ({
      user: { id: 1, email: 'harlan@harlanzw.com' },
      secure: { adminView: { actorEmail: 'harlan@harlanzw.com', targetUserId: 2, expiresAt: Date.now() + 60_000 } },
    }))
    await expect(startView('2')).rejects.toMatchObject({ statusCode: 403 })
  })

  it('returns 400 for invalid user ids and 404 for unknown users', async () => {
    await expect(startView('not-a-number')).rejects.toMatchObject({ statusCode: 400 })
    await expect(startView('999')).rejects.toMatchObject({ statusCode: 404 })
  })
})

describe('00-admin-view middleware', () => {
  async function runMiddleware(method: string, url: string, headers: Record<string, string> = { cookie: 'nuxt-auth-session=sealed' }) {
    const middleware = (await import('#layers/pro-saas/server/middleware/00-admin-view')).default
    const request = new IncomingMessage(new Socket())
    request.method = method
    request.url = url
    request.headers = { host: 'requestindexing.com', ...headers }
    const event = mockRequestEvent(request)
    await middleware(event)
    return event
  }

  it('skips session unsealing on requests with no session cookie', async () => {
    const getSession = vi.fn()
    vi.stubGlobal('getUserSession', getSession)
    await expect(runMiddleware('GET', '/sitemap.xml', {})).resolves.toBeDefined()
    expect(getSession).not.toHaveBeenCalled()
  })

  it('marks valid admin views read-only, allows reads, and blocks mutations, admin routes, and extra auth headers', async () => {
    vi.stubGlobal('getUserSession', async () => ({
      user: { id: 2, email: 'ada@example.test' },
      secure: { adminView: { actorEmail: 'harlan@harlanzw.com', targetUserId: 2, expiresAt: Date.now() + 60_000 } },
    }))

    const readEvent = await runMiddleware('GET', '/pro/dashboard/sites/s_1/indexing')
    expect((readEvent.context as Record<string, unknown>).adminViewReadOnly).toBe(true)

    await expect(runMiddleware('POST', '/api/_gscdump/analytics/v1/sites/s_1/reports')).resolves.toBeDefined()
    await expect(runMiddleware('POST', '/api/_gscdump/partner/v1/sites/s_1/indexing/inspect')).rejects.toMatchObject({ statusCode: 403 })
    await expect(runMiddleware('GET', '/api/admin/users')).rejects.toMatchObject({ statusCode: 403 })
    await expect(runMiddleware('GET', '/api/sites/list', { cookie: 'nuxt-auth-session=sealed', authorization: 'Bearer tok' })).rejects.toMatchObject({ statusCode: 403 })
  })

  it('blocks expired admin views on reads while still allowing DELETE /api/_auth/session to exit', async () => {
    vi.stubGlobal('getUserSession', async () => ({
      user: { id: 2, email: 'ada@example.test' },
      secure: { adminView: { actorEmail: 'harlan@harlanzw.com', targetUserId: 2, expiresAt: Date.now() - 1000 } },
    }))

    await expect(runMiddleware('GET', '/pro/dashboard')).rejects.toMatchObject({ statusCode: 403 })
    await expect(runMiddleware('DELETE', '/api/_auth/session')).resolves.toBeDefined()
    await expect(runMiddleware('GET', '/auth/logout')).resolves.toBeDefined()
  })
})
