import type { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { migratedDatabase, proDatabase } from '~~/tests/support/migrated-d1'
import { createUserWithPersonalTeam } from '#layers/pro-saas/server/utils/create-user-with-personal-team'
import { reconcileGscdumpOnboardingForUser, scheduleGscdumpOnboardingReconcile } from './reconcile-gscdump-onboarding'
import { releaseRefusedSites } from './site-registration-refusal'

// gscdump is the one boundary this file fakes. The lifecycle is ready, every
// property is verified, `registerSite` answers from `registrations`, and this
// partner can read every Site it registered.
const gscdump = vi.hoisted(() => ({
  lifecycleReads: 0,
  accountStatus: 'ready',
  registerSite: vi.fn(),
  readSiteAccess: vi.fn(),
  sendEmail: vi.fn(),
}))

vi.mock('~~/layers/core/server/utils/email', () => ({
  sendEmail: gscdump.sendEmail,
}))

vi.mock('./gscdump-client', () => ({
  useGscdumpClient: () => ({
    getUserLifecycle: async () => {
      gscdump.lifecycleReads++
      return { account: { status: gscdump.accountStatus }, sites: [] }
    },
    waitForUserReady: async () => {
      gscdump.lifecycleReads++
      return { account: { status: 'ready' }, sites: [] }
    },
    getAvailableSites: async () => ({
      sites: [
        { siteUrl: 'https://full.example/', permissionLevel: 'siteOwner', registered: false },
        { siteUrl: 'https://fits.example/', permissionLevel: 'siteOwner', registered: false },
        { siteUrl: 'sc-domain:many.example', permissionLevel: 'siteOwner', registered: false },
      ],
    }),
    registerSite: gscdump.registerSite,
    readSiteAccess: gscdump.readSiteAccess,
  }),
}))
vi.mock('./gscdump-origin', () => ({ getGscdumpWebhookUrl: () => 'https://requestindexing.test/api/webhooks/gscdump' }))
vi.mock('./gscdump-account-status', () => ({ rememberGscdumpAccountStatus: async () => undefined }))
vi.mock('./onboarding', () => ({ updateOnboardingState: async () => undefined }))
vi.mock('./sync-user-gscdump-teams', () => ({ syncUserGscdumpTeams: async () => undefined }))
vi.mock('#domain-events/server', () => ({ dispatchEvent: vi.fn(async () => undefined) }))

type ProDatabase = Parameters<typeof createUserWithPersonalTeam>[0]

function siteState(sqlite: DatabaseSync, domain: string) {
  return sqlite.prepare('SELECT gscdump_site_id AS linked, gscdump_sync_status AS status FROM sites WHERE domain = ?').get(domain)
}

function registeredUrls(): string[] {
  return gscdump.registerSite.mock.calls.map(([params]) => (params as { requestedUrl: string }).requestedUrl)
}

describe('reconcileGscdumpOnboardingForUser and refused Sites', () => {
  let sqlite: DatabaseSync
  let db: ProDatabase
  let userId: number
  let teamId: number

  beforeEach(async () => {
    sqlite = migratedDatabase()
    db = proDatabase(sqlite) as unknown as ProDatabase
    vi.stubGlobal('useDrizzle', () => db)
    gscdump.lifecycleReads = 0
    gscdump.accountStatus = 'ready'
    gscdump.registerSite.mockReset()
    gscdump.readSiteAccess.mockReset().mockResolvedValue({ _tag: 'Readable' })
    gscdump.sendEmail.mockReset().mockResolvedValue({ _tag: 'Sent' })
    gscdump.registerSite.mockImplementation(async ({ requestedUrl }: { requestedUrl: string }) =>
      requestedUrl === 'full.example'
        ? { _tag: 'Refused', refusal: { reason: 'site_allowance', limit: 3 } }
        : { _tag: 'Registered', registration: { siteId: 's_fits', status: 'pending' } })

    const created = await createUserWithPersonalTeam(
      db,
      { name: 'Ada', email: 'ada@example.test', avatar: '', lastLogin: 1, sub: 'sub-ada' },
      { provider: 'google', providerUserId: 'sub-ada', email: 'ada@example.test', emailVerified: true, displayName: 'Ada' },
    )
    userId = created.user.userId
    teamId = created.team.teamId
    const insert = sqlite.prepare('INSERT INTO sites (id, public_id, team_id, owner_id, property, domain, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, 0, 0)')
    insert.run('site-full', 's_full', teamId, userId, 'https://full.example/', 'full.example')
    insert.run('site-fits', 's_fits', teamId, userId, 'https://fits.example/', 'fits.example')
  })

  function reconcile() {
    return reconcileGscdumpOnboardingForUser({ userId, gscdumpUserId: 'u_ada' })
  }

  it('records a refused registration on the Site and links the rest', async () => {
    const result = await reconcile()

    expect(result).toMatchObject({ attemptedSites: 2, linkedSites: 1 })
    expect(siteState(sqlite, 'full.example')).toEqual({ linked: null, status: 'refused' })
    expect(siteState(sqlite, 'fits.example')).toMatchObject({ linked: 's_fits' })
  })

  it('does not register a refused Site again on the next run', async () => {
    await reconcile()
    gscdump.registerSite.mockClear()

    const again = await reconcile()

    expect(again).toMatchObject({ attemptedSites: 0, linkedSites: 0 })
    expect(registeredUrls()).toEqual([])
  })

  // A removed member's cookie, and a `users.current_team_id` written before
  // removal reset it, can still name the old team. Linking that team's Sites
  // to this user's grant would block its members from linking their own.
  it('links nothing on a team the user has left', async () => {
    const bob = await createUserWithPersonalTeam(
      db,
      { name: 'Bob', email: 'bob@example.test', avatar: '', lastLogin: 1, sub: 'sub-bob' },
      { provider: 'google', providerUserId: 'sub-bob', email: 'bob@example.test', emailVerified: true, displayName: 'Bob' },
    )
    sqlite.prepare('INSERT INTO sites (id, public_id, team_id, owner_id, property, domain, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, 0, 0)')
      .run('site-bob', 's_bob', bob.team.teamId, userId, 'https://fits.example/', 'fits.example')
    sqlite.prepare('UPDATE users SET current_team_id = ? WHERE user_id = ?').run(bob.team.teamId, userId)

    const result = await reconcile()

    expect(result).toMatchObject({ attemptedSites: 0, linkedSites: 0 })
    expect(registeredUrls()).toEqual([])
  })

  it.each(['viewer', 'admin', 'editor'] as const)('uses the current %s role before unlinking or registering Sites', async (role) => {
    const bob = await createUserWithPersonalTeam(
      db,
      { name: 'Bob', email: 'bob@example.test', avatar: '', lastLogin: 1, sub: 'sub-bob' },
      { provider: 'google', providerUserId: 'sub-bob', email: 'bob@example.test', emailVerified: true, displayName: 'Bob' },
    )
    sqlite.prepare('INSERT INTO team_memberships (team_id, user_id, role) VALUES (?, ?, ?)').run(bob.team.teamId, userId, role)
    sqlite.prepare('UPDATE users SET current_team_id = ? WHERE user_id = ?').run(bob.team.teamId, userId)
    sqlite.prepare('INSERT INTO sites (id, public_id, team_id, owner_id, property, domain, active, gscdump_site_id, gscdump_sync_status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, 0, 0)')
      .run('site-bob', 's_bob', bob.team.teamId, userId, 'https://fits.example/', 'fits.example', 's_old', 'pending')
    gscdump.readSiteAccess.mockResolvedValue({ _tag: 'NotFound' })

    const result = await reconcile()
    if (role === 'viewer') {
      expect(result).toMatchObject({ attemptedSites: 0, linkedSites: 0 })
      expect(registeredUrls()).toEqual([])
      expect(gscdump.readSiteAccess).not.toHaveBeenCalled()
      expect(sqlite.prepare('SELECT gscdump_site_id FROM sites WHERE id = ?').get('site-bob')).toEqual({ gscdump_site_id: 's_old' })
    }
    else {
      expect(result).toMatchObject({ attemptedSites: 1, linkedSites: 1 })
      expect(registeredUrls()).toEqual(['fits.example'])
      expect(sqlite.prepare('SELECT gscdump_site_id FROM sites WHERE id = ?').get('site-bob')).toEqual({ gscdump_site_id: 's_fits' })
    }
  })

  function addSites(count: number) {
    const insert = sqlite.prepare('INSERT INTO sites (id, public_id, team_id, owner_id, property, domain, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, 0, 0)')
    for (let i = 0; i < count; i++)
      insert.run(`site-${i}`, `s_${i}`, teamId, userId, `https://s${i}.many.example/`, `s${i}.many.example`)
  }

  // A webhook for one gscdump user once fanned out one lifecycle read per
  // Site, and gscdump answered 500 to part of the burst.
  it.each(['ready', 'syncing'])('reads the %s lifecycle once however many Sites it links', async (status) => {
    gscdump.accountStatus = status
    addSites(12)

    const result = await reconcile()

    expect(result).toMatchObject({ attemptedSites: 14, linkedSites: 13 })
    expect(gscdump.lifecycleReads).toBe(status === 'ready' ? 1 : 2)
  })

  it('keeps at most a few Site registrations in flight at once', async () => {
    addSites(12)
    let inFlight = 0
    let peak = 0
    gscdump.registerSite.mockImplementation(async () => {
      peak = Math.max(peak, ++inFlight)
      await new Promise(resolve => setTimeout(resolve, 1))
      inFlight--
      return { _tag: 'Registered', registration: { siteId: 's_fits', status: 'pending' } }
    })

    const result = await reconcile()

    expect(result).toMatchObject({ attemptedSites: 14, linkedSites: 14 })
    expect(peak).toBeLessThanOrEqual(4)
  })

  it('tries a refused Site again once the user acts', async () => {
    await reconcile()
    gscdump.registerSite.mockClear()

    await releaseRefusedSites(db, { teamIds: [teamId], ownerId: userId })
    await reconcile()

    expect(registeredUrls()).toEqual(['full.example'])
  })

  function authEpisodeState() {
    return sqlite.prepare('SELECT gsc_auth_failing_since AS failingSince, gsc_connection_lost_notified_at AS notifiedAt FROM users WHERE user_id = ?').get(userId) as {
      failingSince: number | null
      notifiedAt: number | null
    }
  }

  it('starts a failing episode on first reauth_required, notifies after 24 hours, and clears failingSince on recovery', async () => {
    gscdump.accountStatus = 'reauth_required'
    const t0 = new Date('2026-11-01T00:00:00.000Z')
    const t24 = new Date('2026-11-02T00:00:00.000Z')
    const t25 = new Date('2026-11-02T01:00:00.000Z')

    await reconcileGscdumpOnboardingForUser({ userId, gscdumpUserId: 'u_ada', now: t0 })

    expect(gscdump.sendEmail).not.toHaveBeenCalled()
    expect(authEpisodeState()).toEqual({
      failingSince: Math.floor(t0.getTime() / 1000),
      notifiedAt: null,
    })

    await reconcileGscdumpOnboardingForUser({ userId, gscdumpUserId: 'u_ada', now: t24 })

    expect(gscdump.sendEmail).toHaveBeenCalledTimes(1)
    expect(gscdump.sendEmail).toHaveBeenCalledWith(expect.objectContaining({
      to: 'ada@example.test',
      subject: 'Reconnect Google Search Console in Request Indexing',
    }))
    expect((gscdump.sendEmail.mock.calls[0]![0] as { textBody: string }).textBody).toContain('/pro/dashboard/integrations')
    expect(authEpisodeState()).toEqual({
      failingSince: Math.floor(t0.getTime() / 1000),
      notifiedAt: Math.floor(t24.getTime() / 1000),
    })

    // Same unrecovered episode never emails a second time.
    gscdump.sendEmail.mockClear()
    await reconcileGscdumpOnboardingForUser({ userId, gscdumpUserId: 'u_ada', now: t25 })
    expect(gscdump.sendEmail).not.toHaveBeenCalled()

    // A healthy ready read clears failingSince while preserving the cooldown timestamp.
    gscdump.accountStatus = 'ready'
    await reconcileGscdumpOnboardingForUser({ userId, gscdumpUserId: 'u_ada', now: t25 })
    expect(authEpisodeState()).toEqual({
      failingSince: null,
      notifiedAt: Math.floor(t24.getTime() / 1000),
    })
  })

  it.each([
    ['Skipped', { _tag: 'Skipped', reason: 'dev' }],
    ['NotConfigured', { _tag: 'NotConfigured' }],
  ] as const)('does not stamp gscConnectionLostNotifiedAt when sendEmail returns %s', async (_label, sendResult) => {
    gscdump.accountStatus = 'refresh_missing'
    gscdump.sendEmail.mockResolvedValueOnce(sendResult)
    const failingSince = new Date('2026-11-01T00:00:00.000Z')
    const now = new Date('2026-11-02T01:00:00.000Z')
    sqlite.prepare('UPDATE users SET gsc_auth_failing_since = ? WHERE user_id = ?').run(Math.floor(failingSince.getTime() / 1000), userId)

    await reconcileGscdumpOnboardingForUser({ userId, gscdumpUserId: 'u_ada', now })

    expect(gscdump.sendEmail).toHaveBeenCalledTimes(1)
    expect(authEpisodeState().notifiedAt).toBeNull()
  })

  it('registers webhook-triggered reconcile work with Nitro 3 event.waitUntil', async () => {
    gscdump.accountStatus = 'reauth_required'
    const pending: Promise<unknown>[] = []
    const event = {
      context: {},
      waitUntil: (promise: Promise<unknown>) => {
        pending.push(promise)
      },
    }

    scheduleGscdumpOnboardingReconcile(event as never, { userId, gscdumpUserId: 'u_ada' })

    expect(pending).toHaveLength(1)
    await Promise.all(pending)
    expect(authEpisodeState().failingSince).not.toBeNull()
  })
})
