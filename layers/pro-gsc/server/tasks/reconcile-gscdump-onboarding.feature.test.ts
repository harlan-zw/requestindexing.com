import type { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { migratedDatabase, proDatabase } from '~~/tests/support/migrated-d1'
import { createUserWithPersonalTeam } from '#layers/pro-saas/server/utils/create-user-with-personal-team'
import reconcileTask from './reconcile-gscdump-onboarding'

vi.hoisted(() => {
  ;(globalThis as { defineTask?: unknown }).defineTask = (task: unknown) => task
})

const mocks = vi.hoisted(() => ({
  statusByUser: new Map<string, string>(),
  checkedUsers: [] as string[],
  sendEmail: vi.fn(),
}))

vi.mock('~~/layers/core/server/utils/email', () => ({
  sendEmail: mocks.sendEmail,
}))
vi.mock('../utils/gscdump-client', () => ({
  useGscdumpClient: () => ({
    getUserLifecycle: async (gscdumpUserId: string) => {
      mocks.checkedUsers.push(gscdumpUserId)
      return { account: { status: mocks.statusByUser.get(gscdumpUserId) ?? 'ready' }, sites: [] }
    },
    waitForUserReady: async () => ({ account: { status: 'ready' }, sites: [] }),
    getAvailableSites: async () => ({ sites: [] }),
    readSiteAccess: async () => ({ _tag: 'Readable' }),
    registerSite: vi.fn(),
  }),
}))
vi.mock('../utils/gscdump-account-status', () => ({ rememberGscdumpAccountStatus: async () => undefined }))
vi.mock('../utils/onboarding', () => ({ updateOnboardingState: async () => undefined }))
vi.mock('../utils/sync-user-gscdump-teams', () => ({ syncUserGscdumpTeams: async () => undefined }))
vi.mock('#domain-events/server', () => ({ dispatchEvent: vi.fn(async () => undefined) }))

type ProDatabase = Parameters<typeof createUserWithPersonalTeam>[0]

describe('reconcile-gscdump-onboarding auth-health sweep', () => {
  let sqlite: DatabaseSync
  let db: ProDatabase
  let kv: Map<string, unknown>

  beforeEach(() => {
    sqlite = migratedDatabase()
    db = proDatabase(sqlite) as unknown as ProDatabase
    kv = new Map<string, unknown>([['personal-teams-v1', { _tag: 'Complete', retryUserIds: [] }]])
    mocks.statusByUser.clear()
    mocks.checkedUsers = []
    mocks.sendEmail.mockReset().mockResolvedValue({ _tag: 'Sent' })

    vi.stubGlobal('useDrizzle', () => db)
    vi.stubGlobal('useStorage', () => ({
      getItem: async (key: string) => kv.get(key) ?? null,
      setItem: async (key: string, value: unknown) => {
        kv.set(key, value)
      },
    }))
  })

  async function seedLinkedUser(index: number) {
    const email = `user${index}@example.test`
    const created = await createUserWithPersonalTeam(
      db,
      { name: `User ${index}`, email, avatar: '', lastLogin: 1, sub: `sub-${index}` },
      { provider: 'google', providerUserId: `sub-${index}`, email, emailVerified: true, displayName: `User ${index}` },
    )
    const gscdumpUserId = `u_${index}`
    sqlite.prepare('UPDATE users SET gscdump_user_id = ? WHERE user_id = ?').run(gscdumpUserId, created.user.userId)
    sqlite.prepare(`INSERT INTO sites (id, public_id, team_id, owner_id, property, domain, active, gscdump_site_id, gscdump_site_url, gscdump_sync_status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, 'synced', 0, 0)`)
      .run(`site-${index}`, `s_${index}`, created.team.teamId, created.user.userId, `https://site${index}.example/`, `site${index}.example`, `gs_${index}`, `site${index}.example`)
    return { userId: created.user.userId, gscdumpUserId, email }
  }

  it('sweeps already-linked users in bounded cursor batches and detects dark accounts', async () => {
    const seeded = []
    for (let i = 1; i <= 14; i++)
      seeded.push(await seedLinkedUser(i))
    // User 12 is already dark on gscdump, with no unlinked sites or missed webhooks.
    mocks.statusByUser.set('u_12', 'reauth_required')

    await reconcileTask.run!({ name: 'reconcile-gscdump-onboarding', context: {}, payload: {} } as never)
    expect(mocks.checkedUsers).toEqual(Array.from({ length: 10 }, (_, i) => `u_${i + 1}`))

    mocks.checkedUsers = []
    await reconcileTask.run!({ name: 'reconcile-gscdump-onboarding', context: {}, payload: {} } as never)
    expect(mocks.checkedUsers).toEqual(['u_11', 'u_12', 'u_13', 'u_14'])

    const darkRow = sqlite.prepare('SELECT gsc_auth_failing_since AS failingSince, gsc_connection_lost_notified_at AS notifiedAt FROM users WHERE user_id = ?')
      .get(seeded[11]!.userId) as { failingSince: number | null, notifiedAt: number | null }
    expect(darkRow.failingSince).not.toBeNull()
    expect(darkRow.notifiedAt).toBeNull()

    // Cursor wrapped back to 0 for the next pass.
    mocks.checkedUsers = []
    await reconcileTask.run!({ name: 'reconcile-gscdump-onboarding', context: {}, payload: {} } as never)
    expect(mocks.checkedUsers).toEqual(Array.from({ length: 10 }, (_, i) => `u_${i + 1}`))
  })

  it('prioritizes users with open due unnotified episodes ahead of the cursor batch and sends reconnect email', async () => {
    const seeded = []
    for (let i = 1; i <= 12; i++)
      seeded.push(await seedLinkedUser(i))
    // User 12 is past the cursor head, but has been failing for 25 hours.
    const twentyFiveHoursAgoSec = Math.floor((Date.now() - 25 * 60 * 60 * 1000) / 1000)
    sqlite.prepare('UPDATE users SET gsc_auth_failing_since = ? WHERE user_id = ?').run(twentyFiveHoursAgoSec, seeded[11]!.userId)
    mocks.statusByUser.set('u_12', 'reauth_required')

    await reconcileTask.run!({ name: 'reconcile-gscdump-onboarding', context: {}, payload: {} } as never)

    expect(mocks.checkedUsers[0]).toBe('u_12')
    expect(mocks.checkedUsers).toHaveLength(10)
    expect(mocks.sendEmail).toHaveBeenCalledTimes(1)
    expect(mocks.sendEmail).toHaveBeenCalledWith(expect.objectContaining({
      to: 'user12@example.test',
      subject: 'Reconnect Google Search Console in Request Indexing',
    }))
    const notifiedRow = sqlite.prepare('SELECT gsc_connection_lost_notified_at AS notifiedAt FROM users WHERE user_id = ?')
      .get(seeded[11]!.userId) as { notifiedAt: number | null }
    expect(notifiedRow.notifiedAt).not.toBeNull()
  })
})
