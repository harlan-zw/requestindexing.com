import type { DatabaseSync } from 'node:sqlite'
import { createError } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as schema from '~~/layers/core/server/db/schema'
import { logger } from '~~/shared/server/logger'
import { migratedSqlite, proDatabase, seedSite, seedUser } from '~~/tests/utils/pro-database'
import { disconnectIdentity } from '#layers/pro-saas-auth/server/utils/auth/identity'
import callback from './callback.get'

// Connected Google is the funnel milestone the admin stop table excludes. A
// first-time grant whose gscdump hand-off failed holds no engine key and
// cannot read Search Console, so it must read as a failed connect instead.

const state = vi.hoisted(() => ({
  exchange: vi.fn(),
  introspect: vi.fn(),
  fetch: vi.fn(),
  register: vi.fn(),
  session: vi.fn(),
  emitFirst: vi.fn(async () => true),
}))
vi.hoisted(() => {
  ;(globalThis as { defineEventHandler?: unknown }).defineEventHandler = (handler: unknown) => handler
})
vi.mock('ofetch', () => ({ $fetch: state.fetch }))
vi.mock('gscdump', async importOriginal => ({
  ...await importOriginal<typeof import('gscdump')>(),
  exchangeAuthCodeResult: state.exchange,
  introspectAccessTokenResult: state.introspect,
}))
vi.mock('#layers/pro-gsc/server/utils/gscdump-client', () => ({ useGscdumpClient: () => ({ registerUser: state.register }) }))
vi.mock('#layers/pro-gsc/server/utils/reconcile-gscdump-onboarding', () => ({ scheduleGscdumpOnboardingReconcile: () => undefined }))
vi.mock('#layers/pro-gsc/server/utils/gscdump-account-status', () => ({ forgetGscdumpAccountStatus: async () => undefined }))
vi.mock('#layers/pro-gsc/server/utils/site-registration-refusal', () => ({ releaseRefusedSites: async () => undefined }))

let sqlite: DatabaseSync
let pending: Promise<unknown>[]

beforeEach(() => {
  vi.resetAllMocks()
  pending = []
  sqlite = migratedSqlite()
  seedUser(sqlite, 42)
  state.exchange.mockResolvedValue({ ok: true, value: { accessToken: 'access', refreshToken: 'refresh', expiresAt: 12345, scope: 'email https://www.googleapis.com/auth/webmasters.readonly' } })
  state.emitFirst.mockResolvedValue(true)
  vi.stubGlobal('getQuery', () => ({ code: 'code', state: 'expected' }))
  vi.stubGlobal('getUserSession', async () => ({ user: { id: 42 }, secure: { accountPublicId: 'u_42', googleOauthState: 'expected', googleOauthReturnTo: '/pro/dashboard/onboarding?step=sites', googleOauthAttempt: 'attempt-1' } }))
  vi.stubGlobal('setUserSession', state.session)
  vi.stubGlobal('replaceUserSession', async () => undefined)
  vi.stubGlobal('useRuntimeConfig', () => ({ oauth: { google: { clientId: 'client', clientSecret: 'secret' } } }))
  vi.stubGlobal('getRequestHeader', () => 'request.test')
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('sendRedirect', (_event: unknown, location: string) => location)
  vi.stubGlobal('$fetch', undefined)
  state.fetch.mockResolvedValue({ id: 'google-42', email: 'customer@example.test', name: 'Customer' })
  vi.stubGlobal('useDrizzle', () => proDatabase(sqlite))
  vi.stubGlobal('schema', schema)
  vi.stubGlobal('emitFirstProEvent', state.emitFirst)
  vi.stubGlobal('useGscdumpClient', () => ({ registerUser: state.register }))
})

async function connect() {
  const location = await callback({ waitUntil: (work: Promise<unknown>) => pending.push(work) } as never)
  await Promise.all(pending)
  return location
}

const connectEvents = () => sqlite.prepare('SELECT type, payload FROM pro_events WHERE user_id = 42 ORDER BY pro_event_id').all().map(row => ({ type: row.type, ...JSON.parse(row.payload as string) }))

describe('the first Google grant', () => {
  it('rejects a pending connection after a sign-in method was removed', async () => {
    sqlite.exec('INSERT INTO user_identities (user_id, provider, provider_user_id) VALUES (42, \'google\', \'google-42\'), (42, \'github\', \'github-42\')')
    await disconnectIdentity(proDatabase(sqlite), { userId: 42, publicId: 'u_42' }, 'google', { githubSignIn: true })
    state.register.mockResolvedValue({ userId: 'u_new', apiKey: 'gsd_new' })
    expect(await connect()).toContain('error=gsc_connect_failed')
    expect(state.register).not.toHaveBeenCalled()
  })

  it('keeps a replacement account untouched when the original account has gone', async () => {
    sqlite.exec('UPDATE users SET public_id = \'replacement\' WHERE user_id = 42')
    state.register.mockResolvedValue({ userId: 'u_new', apiKey: 'gsd_new' })
    expect(await connect()).toContain('error=gsc_connect_failed')
    expect(state.register).not.toHaveBeenCalled()
    expect(connectEvents()).toEqual([])
  })

  it('does not save a connection if the account changes during handoff', async () => {
    state.register.mockImplementationOnce(async () => {
      sqlite.exec('UPDATE users SET public_id = \'replacement\' WHERE user_id = 42')
      return { userId: 'u_new', apiKey: 'gsd_new' }
    })
    expect(await connect()).toContain('error=gsc_connect_failed')
    expect(sqlite.prepare('SELECT gscdump_api_key FROM users WHERE user_id = 42').get()?.gscdump_api_key).toBeNull()
    expect(state.emitFirst).not.toHaveBeenCalled()
    expect(connectEvents()).toEqual([])
  })

  it('does not log database parameters on a failed credential write', async () => {
    using errors = vi.spyOn(logger, 'error').mockImplementation(() => {})
    sqlite.exec(`CREATE TRIGGER reject_credentials BEFORE UPDATE OF gscdump_api_key ON users
      BEGIN SELECT RAISE(ABORT, 'unavailable'); END`)
    state.register.mockResolvedValue({ userId: 'u_new', apiKey: 'fixture-private-value' })
    expect(await connect()).toContain('error=gsc_connect_failed')
    expect(errors).toHaveBeenCalled()
    expect(JSON.stringify(errors.mock.calls)).not.toContain('fixture-private-value')
  })

  it('returns to connect if Google cannot confirm any scope', async () => {
    state.exchange.mockResolvedValue({ ok: true, value: { accessToken: 'access', refreshToken: 'refresh', expiresAt: 12345 } })
    state.introspect.mockResolvedValue({ ok: false, error: 'unavailable' })
    state.register.mockResolvedValue({ userId: 'u_new', apiKey: 'gsd_new' })
    expect(await connect()).toContain('error=gsc_connect_failed')
    expect(state.register).not.toHaveBeenCalled()
  })

  it('returns to connect if the database cannot reserve the account', async () => {
    sqlite.exec(`CREATE TRIGGER reject_lease BEFORE UPDATE OF gsc_connect_lease_until ON users
      BEGIN SELECT RAISE(ABORT, 'unavailable'); END`)
    expect(await connect()).toContain('error=gsc_connect_failed')
    expect(state.register).not.toHaveBeenCalled()
  })

  it('still saves the partner key if the team read fails', async () => {
    sqlite.exec('DROP TABLE team_memberships')
    state.register.mockResolvedValue({ userId: 'u_new', apiKey: 'gsd_new' })
    expect(await connect()).toBe('/pro/dashboard/onboarding?step=sites')
    expect(sqlite.prepare('SELECT gscdump_api_key FROM users WHERE user_id = 42').get()?.gscdump_api_key).toBe('gsd_new')
  })

  it('preserves a successful redirect if lease cleanup fails', async () => {
    sqlite.exec(`CREATE TRIGGER reject_release BEFORE UPDATE OF gsc_connect_lease_until ON users
      WHEN NEW.gsc_connect_lease_until IS NULL BEGIN SELECT RAISE(ABORT, 'unavailable'); END`)
    state.register.mockResolvedValue({ userId: 'u_new', apiKey: 'gsd_new' })
    expect(await connect()).toBe('/pro/dashboard/onboarding?step=sites')
  })

  it('prevents overlapping callbacks from rotating the same partner key twice', async () => {
    const started = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    state.register.mockResolvedValue({ userId: 'u_new', apiKey: 'second' })
    state.register.mockImplementationOnce(async () => {
      started.resolve()
      await resume.promise
      return { userId: 'u_new', apiKey: 'first' }
    })
    const first = connect()
    await started.promise
    const other = await connect()
    resume.resolve()
    expect(await first).toBe('/pro/dashboard/onboarding?step=sites')
    expect(other).toContain('error=gsc_connect_failed')
    expect(connectEvents()).toEqual([{ type: 'gsc_connect_failed', reason: 'connect_in_progress', attempt: 'attempt-1' }])
    expect(state.register).toHaveBeenCalledTimes(1)
  })

  it('records Connected Google once gscdump holds a key for the account', async () => {
    state.register.mockResolvedValue({ userId: 'u_new', apiKey: 'gsd_new' })
    expect(await connect()).toBe('/pro/dashboard/onboarding?step=sites')
    expect(state.emitFirst).toHaveBeenCalledWith(expect.anything(), 42, 'gsc_connected', expect.anything())
    expect(connectEvents()).toEqual([])
  })

  it('records a failed connect, not Connected Google, when the gscdump hand-off fails', async () => {
    state.register.mockRejectedValue(createError({ statusCode: 503, message: 'Unavailable', data: { code: 'temporarily_unavailable' } }))
    // The step that asked shows the failed alert, as a cancelled grant does.
    const location = await connect()
    expect(location).toMatch(/^\/pro\/dashboard\/onboarding\?step=connect&error=gsc_connect_failed/)
    expect(location).not.toContain('Unavailable')
    expect(state.session).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ gscConnected: true }))
    expect(state.emitFirst).not.toHaveBeenCalledWith(expect.anything(), 42, 'gsc_connected', expect.anything())
    expect(connectEvents()).toEqual([{ type: 'gsc_connect_failed', reason: 'engine', attempt: 'attempt-1' }])
  })

  it('records a failed connect when Google returned no refresh token', async () => {
    sqlite.exec('UPDATE users SET gsc_connect_lease_until = 9999999999999 WHERE user_id = 42')
    sqlite.exec(`INSERT INTO google_oauth_clients (google_oauth_client_id, label, client_id, client_secret)
      VALUES (1, 'indexing', 'id', 'secret')`)
    sqlite.prepare(`INSERT INTO google_accounts (user_id, type, payload, tokens, google_oauth_client_id)
      VALUES (42, 'indexing', '{}', ?, 1)`).run(JSON.stringify({ refresh_token: 'unrelated' }))
    state.exchange.mockResolvedValue({ ok: true, value: { accessToken: 'access', refreshToken: null, expiresAt: 12345, scope: 'email https://www.googleapis.com/auth/webmasters.readonly' } })
    expect(await connect()).toMatch(/error=gsc_connect_failed/)
    expect(state.emitFirst).not.toHaveBeenCalledWith(expect.anything(), 42, 'gsc_connected', expect.anything())
    expect(state.register).not.toHaveBeenCalled()
    expect(connectEvents()).toEqual([{ type: 'gsc_connect_failed', reason: 'refresh_token', attempt: 'attempt-1' }])
  })

  it('records a failed connect, and marks the return, when Google user info fails', async () => {
    sqlite.exec('UPDATE users SET gsc_connect_lease_until = 9999999999999 WHERE user_id = 42')
    state.fetch.mockRejectedValue(new Error('userinfo unavailable'))
    expect(await connect()).toMatch(/error=gsc_connect_failed/)
    expect(state.register).not.toHaveBeenCalled()
    expect(state.emitFirst).not.toHaveBeenCalledWith(expect.anything(), 42, 'gsc_connected', expect.anything())
    expect(connectEvents()).toEqual([{ type: 'gsc_connect_failed', reason: 'userinfo', attempt: 'attempt-1' }])
  })
})

describe('the connect-a-Site email', () => {
  const connectSiteRows = () => sqlite.prepare('SELECT user_id AS userId, status FROM drip_emails WHERE sequence = ?').all('connect-site')

  beforeEach(() => {
    state.register.mockResolvedValue({ userId: 'u_new', apiKey: 'gsd_new' })
    vi.stubGlobal('useRuntimeConfig', () => ({ oauth: { google: { clientId: 'client', clientSecret: 'secret' } }, onboardingDripEnabled: true }))
  })

  it('enrols on the first Google connect while the Team has no Site', async () => {
    await connect()
    expect(connectSiteRows()).toEqual([{ userId: 42, status: 'active' }])
  })

  it('does not enrol when the Team already has a Site', async () => {
    seedSite(sqlite, { id: 'site-1', teamId: 42, ownerId: 42, domain: 'studio-example.de' })
    await connect()
    expect(connectSiteRows()).toEqual([])
  })

  it('does not enrol a user who connected Google before, so no existing user is backfilled', async () => {
    state.emitFirst.mockResolvedValue(false)
    await connect()
    expect(connectSiteRows()).toEqual([])
  })

  it('does not enrol when the gscdump hand-off fails', async () => {
    state.register.mockRejectedValue(createError({ statusCode: 503, message: 'Unavailable' }))
    await connect()
    expect(connectSiteRows()).toEqual([])
  })
})
