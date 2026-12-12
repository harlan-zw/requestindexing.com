import type { AuthIdentityRow, AuthProviderId, NormalizedIdentity } from '../../../shared/types/auth'
import { and, eq, exists, inArray, ne, notExists } from 'drizzle-orm'
import * as schema from '#layers/pro-saas/server/database'

const { users, userIdentities } = schema

/**
 * The lowercased emails a person has proven they own. An OAuth provider's
 * unverified profile email proves nothing, so it never authorizes access.
 */
export function verifiedIdentityEmails(
  identities: ReadonlyArray<Pick<AuthIdentityRow, 'email' | 'emailVerified'>>,
): string[] {
  return Array.from(new Set(
    identities
      .filter(identity => identity.emailVerified && identity.email)
      .map(identity => identity.email!.toLowerCase()),
  ))
}

function rowToIdentity(row: typeof userIdentities.$inferSelect): AuthIdentityRow {
  return {
    userId: row.userId,
    provider: row.provider as AuthProviderId,
    providerUserId: row.providerUserId,
    email: row.email ?? null,
    emailVerified: !!row.emailVerified,
    displayName: row.displayName ?? null,
    avatarUrl: row.avatarUrl ?? null,
    linkedAt: row.linkedAt ?? null,
    lastUsedAt: row.lastUsedAt ?? null,
  }
}

export async function resolveExistingUser(
  db: ReturnType<typeof useDrizzle>,
  provider: AuthProviderId,
  providerUserId: string,
) {
  const match = await db.select({ user: users }).from(userIdentities).innerJoin(users, eq(users.userId, userIdentities.userId)).where(and(eq(userIdentities.provider, provider), eq(userIdentities.providerUserId, providerUserId))).get()
  if (match)
    return { user: match.user, matchedBy: 'identity' as const }

  // Accounts from before multi-provider sign-in have only a Google subject.
  // Once a provider is linked, the identity table owns sign-in decisions.
  if (provider === 'google') {
    const linked = db.select({ id: userIdentities.userId }).from(userIdentities).where(eq(userIdentities.userId, users.userId))
    const legacyUser = await db.select().from(users).where(and(eq(users.sub, providerUserId), notExists(linked))).get()
    if (legacyUser)
      return { user: legacyUser, matchedBy: 'legacy-sub' as const }
  }

  return { user: null, matchedBy: null }
}

export async function findCrossProviderConflict(
  db: ReturnType<typeof useDrizzle>,
  provider: AuthProviderId,
  userId: number,
) {
  // If a user exists but has only the OTHER provider's identity, refuse silent
  // linking and instruct them to use the original method.
  const otherIdentities = await db.query.userIdentities.findMany({
    where: and(eq(userIdentities.userId, userId), ne(userIdentities.provider, provider)),
  }).catch(() => [])
  return otherIdentities.map(r => r.provider as AuthProviderId)
}

export async function getIdentityForUser(
  db: ReturnType<typeof useDrizzle>,
  userId: number,
  provider: AuthProviderId,
) {
  const row = await db.query.userIdentities.findFirst({
    where: and(eq(userIdentities.userId, userId), eq(userIdentities.provider, provider)),
  }).catch(() => null)
  return row ? rowToIdentity(row) : null
}

export async function getUserIdentities(
  db: ReturnType<typeof useDrizzle>,
  userId: number,
): Promise<AuthIdentityRow[]> {
  const rows = await db.query.userIdentities.findMany({
    where: eq(userIdentities.userId, userId),
  }).catch(() => [])
  return rows.map(rowToIdentity)
}

export async function findIdentityByProviderEmail(
  db: ReturnType<typeof useDrizzle>,
  provider: AuthProviderId,
  email: string,
): Promise<{ userId: number, identity: AuthIdentityRow } | null> {
  const row = await db.query.userIdentities.findFirst({
    where: and(eq(userIdentities.provider, provider), eq(userIdentities.email, email)),
  }).catch(() => null)
  if (!row)
    return null
  return { userId: row.userId, identity: rowToIdentity(row) }
}

export async function getPrimaryIdentity(
  db: ReturnType<typeof useDrizzle>,
  userId: number,
): Promise<AuthIdentityRow | null> {
  const rows = await getUserIdentities(db, userId)
  if (!rows.length)
    return null
  return rows.sort((a, b) => (b.lastUsedAt?.getTime() ?? 0) - (a.lastUsedAt?.getTime() ?? 0))[0] ?? null
}

export async function getPrimaryIdentitiesForUsers(
  db: ReturnType<typeof useDrizzle>,
  userIds: number[],
): Promise<Map<number, AuthIdentityRow>> {
  const map = new Map<number, AuthIdentityRow>()
  if (!userIds.length)
    return map
  const rows = await db.query.userIdentities.findMany({
    where: inArray(userIdentities.userId, userIds),
  }).catch(() => [])
  const lastMs = new Map<number, number>()
  for (const row of rows) {
    const cur = row.lastUsedAt?.getTime() ?? 0
    const prev = lastMs.get(row.userId) ?? -1
    if (cur >= prev) {
      lastMs.set(row.userId, cur)
      map.set(row.userId, rowToIdentity(row))
    }
  }
  return map
}

export interface UserDisplayMeta {
  name: string | null
  email: string | null
  avatarUrl: string | null
  githubProfileUrl: string | null
}

// Batch helper for admin / aggregator endpoints. One pass over user_identities,
// returning the display meta keyed by userId. `githubProfileUrl` is derived from
// the github identity's displayName (the GitHub login) so admin UIs can keep the
// click-through to the github.com profile after the legacy column is dropped.
export async function getUserDisplayMetaMap(
  db: ReturnType<typeof useDrizzle>,
  userIds: number[],
): Promise<Map<number, UserDisplayMeta>> {
  const map = new Map<number, UserDisplayMeta>()
  if (!userIds.length)
    return map
  const rows = await db.query.userIdentities.findMany({
    where: inArray(userIdentities.userId, userIds),
  }).catch(() => [])
  const primary = new Map<number, typeof rows[number]>()
  const github = new Map<number, typeof rows[number]>()
  for (const row of rows) {
    const cur = row.lastUsedAt?.getTime() ?? 0
    const prev = primary.get(row.userId)?.lastUsedAt?.getTime() ?? -1
    if (cur >= prev)
      primary.set(row.userId, row)
    if (row.provider === 'github')
      github.set(row.userId, row)
  }
  for (const userId of userIds) {
    const p = primary.get(userId)
    const gh = github.get(userId)
    map.set(userId, {
      name: p?.displayName ?? null,
      email: p?.email ?? null,
      avatarUrl: p?.avatarUrl ?? null,
      githubProfileUrl: gh?.displayName ? `https://github.com/${gh.displayName}` : null,
    })
  }
  return map
}

export interface UpsertIdentityInput {
  userId: number
  provider: AuthProviderId
  identity: NormalizedIdentity
}

export async function upsertIdentity(
  db: ReturnType<typeof useDrizzle>,
  input: UpsertIdentityInput,
): Promise<AuthIdentityRow> {
  const now = new Date()
  const existing = await db.query.userIdentities.findFirst({
    where: and(eq(userIdentities.provider, input.provider), eq(userIdentities.providerUserId, input.identity.providerUserId)),
  }).catch(() => null)
  if (existing) {
    await db.update(userIdentities)
      .set({
        email: input.identity.email,
        emailVerified: input.identity.emailVerified,
        displayName: input.identity.name ?? existing.displayName ?? null,
        avatarUrl: input.identity.avatarUrl ?? existing.avatarUrl ?? null,
        lastUsedAt: now,
      })
      .where(and(eq(userIdentities.provider, input.provider), eq(userIdentities.providerUserId, input.identity.providerUserId)))
      .catch(() => null)
    return rowToIdentity({ ...existing, lastUsedAt: now })
  }
  await db.insert(userIdentities).values({
    userId: input.userId,
    provider: input.provider,
    providerUserId: input.identity.providerUserId,
    email: input.identity.email,
    emailVerified: input.identity.emailVerified,
    displayName: input.identity.name ?? null,
    avatarUrl: input.identity.avatarUrl ?? null,
    linkedAt: now,
    lastUsedAt: now,
  }).catch(() => null)
  const row = await db.query.userIdentities.findFirst({
    where: and(eq(userIdentities.provider, input.provider), eq(userIdentities.providerUserId, input.identity.providerUserId)),
  })
  if (!row)
    throw new Error('upsertIdentity: insert failed')
  return rowToIdentity(row)
}

export async function disconnectIdentity(
  db: ReturnType<typeof useDrizzle>,
  userId: number,
  provider: AuthProviderId,
): Promise<{ ok: boolean, reason?: 'last_identity' | 'not_found' }> {
  const target = and(eq(userIdentities.userId, userId), eq(userIdentities.provider, provider))
  const another = db.select({ id: userIdentities.userId }).from(userIdentities).where(and(eq(userIdentities.userId, userId), ne(userIdentities.provider, provider)))
  const subject = db.select({ sub: userIdentities.providerUserId }).from(userIdentities).where(target)

  // D1 commits both changes together. Check for another provider inside the
  // delete so two concurrent requests cannot remove the last sign-in method.
  // The legacy column is unique and required, even after disconnection.
  const [, removed] = await db.batch([
    db.update(users)
      .set({ sub: `unlinked:${crypto.randomUUID()}` })
      .where(and(eq(users.userId, userId), inArray(users.sub, subject), exists(another))),
    db.delete(userIdentities).where(and(target, exists(another))).returning({ id: userIdentities.userId }),
  ])
  if (removed.length)
    return { ok: true }
  const remaining = await db.select({ id: userIdentities.userId }).from(userIdentities).where(target).get()
  return { ok: false, reason: remaining ? 'last_identity' : 'not_found' }
}

export type AttachConflict
  = | { ok: false, reason: 'already_linked_other_user' }
    | { ok: false, reason: 'already_linked_self' }

export async function attachIdentityToUser(
  db: ReturnType<typeof useDrizzle>,
  userId: number,
  provider: AuthProviderId,
  identity: NormalizedIdentity,
): Promise<{ ok: true, identity: AuthIdentityRow } | AttachConflict> {
  // Conflict: provider account already attached to another user.
  const conflict = await db.query.userIdentities.findFirst({
    where: and(eq(userIdentities.provider, provider), eq(userIdentities.providerUserId, identity.providerUserId)),
  }).catch(() => null)
  if (conflict && conflict.userId !== userId)
    return { ok: false, reason: 'already_linked_other_user' }
  if (conflict && conflict.userId === userId)
    return { ok: false, reason: 'already_linked_self' }
  const row = await upsertIdentity(db, { userId, provider, identity })
  return { ok: true, identity: row }
}
