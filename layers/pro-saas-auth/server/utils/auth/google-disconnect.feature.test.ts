import { beforeEach, expect, it } from 'vitest'
import { d1Database, migratedSqlite, seedUser } from '~~/tests/utils/pro-database'
import { userIdentities } from '#layers/pro-saas/server/database'
import { attachIdentityToUser, disconnectIdentity, resolveExistingUser, upsertIdentity } from './identity'

let sqlite: ReturnType<typeof migratedSqlite>
let db: ReturnType<typeof d1Database>

beforeEach(() => {
  sqlite = migratedSqlite()
  seedUser(sqlite, 7)
  db = d1Database(sqlite)
})

const account = { userId: 7, publicId: 'u_7' }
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
  expect(await disconnectIdentity(db, account, 'google', { githubSignIn: true })).toEqual({ ok: true })
  expect((await resolveExistingUser(db, 'google', 'sub-7')).user).toBeNull()
  expect((await resolveExistingUser(db, 'github', 'github-7')).user?.userId).toBe(7)
  expect(await disconnectIdentity(db, account, 'google', { githubSignIn: true })).toEqual({ ok: false, reason: 'not_found' })
  // The previous subject must stay retired even if linked identities disappear later.
  await db.delete(userIdentities)
  expect((await resolveExistingUser(db, 'google', 'sub-7')).user).toBeNull()
})

it('keeps one sign-in method when both removals arrive together', async () => {
  await db.insert(userIdentities).values([google, github])
  const results = await Promise.all([disconnectIdentity(db, account, 'google', { githubSignIn: true }), disconnectIdentity(db, account, 'github')])
  expect(results.filter(result => result.ok)).toHaveLength(1)
  expect(results).toContainEqual({ ok: false, reason: 'last_identity' })
  expect(await db.select().from(userIdentities)).toHaveLength(1)
})

it('reports an unavailable identity store instead of treating the account as new', async () => {
  const unavailable = d1Database(sqlite, { unavailable: true })
  await expect(resolveExistingUser(unavailable, 'google', 'sub-7')).rejects.toThrow()
})

it('keeps Google when the only other sign-in provider is disabled', async () => {
  await db.insert(userIdentities).values([google, github])
  expect(await disconnectIdentity(db, account, 'google', { githubSignIn: false })).toEqual({ ok: false, reason: 'last_identity' })
  expect((await resolveExistingUser(db, 'google', 'sub-7')).user?.userId).toBe(7)
})

const signIn = {
  userId: 7,
  provider: 'google' as const,
  identity: { providerUserId: 'sub-7', email: 'user@example.test', emailVerified: true, allVerifiedEmails: [] },
  signIn: { publicId: 'u_7' },
}

it('refuses to finish an earlier sign-in after the provider is removed', async () => {
  await db.insert(userIdentities).values([google, github])
  expect((await resolveExistingUser(db, 'google', 'sub-7')).matchedBy).toBe('identity')
  await disconnectIdentity(db, account, 'google', { githubSignIn: true })
  await expect(upsertIdentity(db, signIn)).rejects.toThrow()
  expect((await resolveExistingUser(db, 'google', 'sub-7')).user).toBeNull()
})

it('confirms an existing sign-in only for the original account', async () => {
  await db.insert(userIdentities).values(google)
  sqlite.exec('UPDATE users SET public_id = \'replacement\' WHERE user_id = 7')
  await expect(upsertIdentity(db, signIn)).rejects.toThrow()
  expect((await db.select().from(userIdentities).get())?.email).toBeNull()
})

it('lets two first sign-ins claim the same legacy account once', async () => {
  const first = { ...signIn, signIn: { publicId: 'u_7', legacy: true } }
  const results = await Promise.all([upsertIdentity(db, first), upsertIdentity(db, first)])
  expect(results.map(row => row.userId)).toEqual([7, 7])
  expect(await db.select().from(userIdentities)).toHaveLength(1)
})

it('keeps the original Google sign-in when a legacy account adds GitHub', async () => {
  const linked = await attachIdentityToUser(db, 7, 'github', { ...signIn.identity, providerUserId: github.providerUserId })
  expect(linked.ok).toBe(true)
  expect((await resolveExistingUser(db, 'google', 'sub-7')).user?.userId).toBe(7)
  expect((await resolveExistingUser(db, 'github', 'github-7')).user?.userId).toBe(7)
  expect(await disconnectIdentity(db, account, 'google', { githubSignIn: true })).toEqual({ ok: true })
  expect((await resolveExistingUser(db, 'google', 'sub-7')).user).toBeNull()
})

it('reports a missing method even if the other provider is disabled', async () => {
  await db.insert(userIdentities).values(github)
  expect(await disconnectIdentity(db, account, 'google', { githubSignIn: false })).toEqual({ ok: false, reason: 'not_found' })
})

it('leaves both methods alone if the account changes before the removal writes', async () => {
  await db.insert(userIdentities).values([google, github])
  sqlite.exec('UPDATE users SET public_id = \'replacement\' WHERE user_id = 7')
  expect((await disconnectIdentity(db, account, 'google', { githubSignIn: true })).ok).toBe(false)
  expect(await db.select().from(userIdentities)).toHaveLength(2)
})
