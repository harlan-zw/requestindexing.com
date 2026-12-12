import type { DatabaseSync } from 'node:sqlite'
import { createError, defineEventHandler } from 'h3'
import { mockEvent } from 'nitro/h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { isAdminEmail } from '~~/apps/admin/server/utils/admin'
import { d1Database, migratedSqlite, seedUser } from '~~/tests/utils/pro-database'

const h = vi.hoisted(() => ({
  session: { user: { id: 2, email: 'user-2@example.test' }, secure: { accountPublicId: 'u_2' } } as Record<string, unknown>,
  db: null as unknown,
  client: null as unknown,
  probe: vi.fn(),
}))

vi.mock('#layers/pro-gsc/server/utils/gscdump-client', async importOriginal => ({
  ...await importOriginal<typeof import('#layers/pro-gsc/server/utils/gscdump-client')>(),
  useGscdumpClient: () => h.client,
}))
vi.mock('#layers/pro-saas/server/utils/canonical-host-probe', () => ({
  probeCanonicalHost: (...args: unknown[]) => h.probe(...args),
}))

vi.stubGlobal('defineEventHandler', defineEventHandler)
vi.stubGlobal('createError', createError)
vi.stubGlobal('setResponseHeader', vi.fn())
vi.stubGlobal('useDrizzle', () => h.db)
vi.stubGlobal('getRouterParam', () => undefined)
vi.stubGlobal('getUserSession', async () => h.session)
vi.stubGlobal('clearUserSession', vi.fn())
vi.stubGlobal('isAdminEmail', isAdminEmail)

describe('gET /api/pro/gsc-host-check', () => {
  let sqlite: DatabaseSync

  beforeEach(() => {
    vi.clearAllMocks()
    sqlite = migratedSqlite()
    seedUser(sqlite, 2)
    sqlite.prepare('UPDATE users SET gscdump_user_id = \'u_agent\', gscdump_api_key = \'key\' WHERE user_id = 2').run()
    h.db = d1Database(sqlite)
  })

  // A skipped check saw nothing, so it is unknown, never "no redirect".
  it('refuses to probe hosts not covered by a verified Search Console property, and says the answer is unknown', async () => {
    h.client = {
      getAvailableSites: async () => ({
        sites: [
          { siteUrl: 'https://owned.example/', permissionLevel: 'siteOwner', registered: false },
          { siteUrl: 'https://unverified.example/', permissionLevel: 'siteUnverifiedUser', registered: false },
        ],
      }),
    }
    const { default: handler } = await import('./gsc-host-check.get')

    expect(await handler(mockEvent('/api/pro/gsc-host-check?host=other.example'))).toEqual({ redirect: null, unknown: true })
    expect(await handler(mockEvent('/api/pro/gsc-host-check?host=unverified.example'))).toEqual({ redirect: null, unknown: true })
    expect(h.probe).not.toHaveBeenCalled()
  })

  it('probes and returns redirect advice when a verified Search Console property covers the host', async () => {
    h.client = {
      getAvailableSites: async () => ({
        sites: [{ siteUrl: 'sc-domain:owned.example', permissionLevel: 'siteOwner', registered: false }],
      }),
    }
    h.probe.mockResolvedValue({ _tag: 'Redirects', redirect: { _tag: 'host-redirects', from: 'owned.example', to: 'www.owned.example' } })
    const { default: handler } = await import('./gsc-host-check.get')

    expect(await handler(mockEvent('/api/pro/gsc-host-check?host=owned.example'))).toEqual({
      redirect: { _tag: 'host-redirects', from: 'owned.example', to: 'www.owned.example' },
    })
    expect(h.probe).toHaveBeenCalledWith('owned.example', { timeoutMs: 2_500 })
  })

  // Connect a Site recommends a pair host only from a redirect it saw.
  it('says the check is unknown when the host cannot be probed or the properties cannot be read', async () => {
    h.client = {
      getAvailableSites: async () => ({
        sites: [{ siteUrl: 'sc-domain:owned.example', permissionLevel: 'siteOwner', registered: false }],
      }),
    }
    h.probe.mockResolvedValue({ _tag: 'Unknown' })
    const { default: handler } = await import('./gsc-host-check.get')
    expect(await handler(mockEvent('/api/pro/gsc-host-check?host=owned.example'))).toEqual({ redirect: null, unknown: true })

    h.probe.mockResolvedValue({ _tag: 'NoRedirect' })
    expect(await handler(mockEvent('/api/pro/gsc-host-check?host=owned.example'))).toEqual({ redirect: null })

    h.client = {
      getAvailableSites: async () => {
        throw new Error('gscdump unavailable')
      },
    }
    h.probe.mockClear()
    expect(await handler(mockEvent('/api/pro/gsc-host-check?host=owned.example'))).toEqual({ redirect: null, unknown: true })
    expect(h.probe).not.toHaveBeenCalled()
  })
})
