import { beforeEach, expect, it } from 'vitest'
import { d1Database, migratedSqlite, seedUser } from '~~/tests/utils/pro-database'
import { userIdentities } from '#layers/pro-saas/server/database'
import { disconnectIdentity, resolveExistingUser } from './identity'

let sqlite: ReturnType<typeof migratedSqlite>
let db: ReturnType<typeof d1Database>

beforeEach(() => {
  sqlite = migratedSqlite()
  seedUser(sqlite, 7)
  db = d1Database(sqlite)
})

const google = { userId: 7, provider: 'google', providerUserId: 'sub-7' } as const
const github = { userId: 7, provider: 'github', providerUserId: 'github-7' } as const

it('recognises the original Google sign-in only before the account has any linked identity', async () => {
  expect(await resolveExistingUser(db, 'google', 'sub-7')).toMatchObject({ user: { userId: 7 }, matchedBy: 'legacy-sub' })
  expect((await resolveExistingUser(db, 'github', 'sub-7')).user).toBeNull()
  await db.insert(userIdentities).values(github)
  expect((await resolveExistingUser(db, 'google', 'sub-7')).user).toBeNull()
})

it('keeps Google disconnected and lets the remaining provider sign in', async () => {
  await db.insert(userIdentities).values([google, github])
  expect(await disconnectIdentity(db, 7, 'google')).toEqual({ ok: true })
  expect((await resolveExistingUser(db, 'google', 'sub-7')).user).toBeNull()
  expect((await resolveExistingUser(db, 'github', 'github-7')).user?.userId).toBe(7)
  expect(await disconnectIdentity(db, 7, 'google')).toEqual({ ok: false, reason: 'not_found' })
  // The previous subject must stay retired even if linked identities disappear later.
  await db.delete(userIdentities)
  expect((await resolveExistingUser(db, 'google', 'sub-7')).user).toBeNull()
})

it('keeps one sign-in method when both removals arrive together', async () => {
  await db.insert(userIdentities).values([google, github])
  const results = await Promise.all([disconnectIdentity(db, 7, 'google'), disconnectIdentity(db, 7, 'github')])
  expect(results.filter(result => result.ok)).toHaveLength(1)
  expect(results).toContainEqual({ ok: false, reason: 'last_identity' })
  expect(await db.select().from(userIdentities)).toHaveLength(1)
})

it('reports an unavailable identity store instead of treating the account as new', async () => {
  const unavailable = d1Database(sqlite, { unavailable: true })
  await expect(resolveExistingUser(unavailable, 'google', 'sub-7')).rejects.toThrow()
})
