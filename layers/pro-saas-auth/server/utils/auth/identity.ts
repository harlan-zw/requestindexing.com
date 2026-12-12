import type { ProSaasFeatures } from '#layers/pro-saas/shared/features'
import type { AuthIdentityRow, AuthProviderId, NormalizedIdentity } from '../../../shared/types/auth'
import { and, eq, exists, inArray, ne, notExists, sql } from 'drizzle-orm'
import * as schema from '#layers/pro-saas/server/database'
import { proSaasFeatureEnabled } from '#layers/pro-saas/shared/features'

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
  // Resolve both possibilities in one snapshot while a first login migrates.
  const providerKey = and(eq(userIdentities.provider, provider), eq(userIdentities.providerUserId, providerUserId))
  const user = { userId: users.userId, publicId: users.publicId, signInRevision: users.signInRevision }
  const linked = db.select({ user, legacy: sql<number>`0`.as('is_legacy') }).from(userIdentities).innerJoin(users, eq(users.userId, userIdentities.userId)).where(providerKey)
  const anyIdentity = db.select({ id: userIdentities.userId }).from(userIdentities).where(eq(userIdentities.userId, users.userId))
  const original = db.select({ user, legacy: sql<number>`1`.as('is_legacy') }).from(users).where(and(eq(users.sub, providerUserId), notExists(anyIdentity)))
  const match = await (provider === 'google' ? linked.unionAll(original) : linked).limit(1).get()
  if (!match)
    return { user: null, matchedBy: null }
  return { user: match.user, matchedBy: match.legacy ? 'legacy-sub' as const : 'identity' as const }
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
  signIn?: { publicId: string, legacy?: boolean }
}

export async function upsertIdentity(
  db: ReturnType<typeof useDrizzle>,
  input: UpsertIdentityInput,
): Promise<AuthIdentityRow> {
  const { userId, provider, identity, signIn } = input
  const now = new Date()
  const fields = {
    email: identity.email,
    emailVerified: identity.emailVerified,
    displayName: identity.name ?? undefined,
    avatarUrl: identity.avatarUrl ?? undefined,
    lastUsedAt: now,
  }

  if (signIn) {
    if (signIn.legacy && provider === 'google') {
      // Claim an unmigrated account only while the original subject still matches.
      // A concurrent first login can create the same row before this statement.
      await db.run(sql`
        INSERT INTO user_identities (user_id, provider, provider_user_id, linked_at)
        SELECT user_id, 'google', sub, unixepoch() FROM users
        WHERE user_id = ${userId} AND public_id = ${signIn.publicId} AND sub = ${identity.providerUserId}
          AND NOT EXISTS (SELECT 1 FROM user_identities WHERE user_id = ${userId})
        ON CONFLICT DO NOTHING
      `)
    }
    // A sign-in may refresh an identity, but only an explicit link can add one.
    const owner = db.select({ id: users.userId }).from(users).where(and(eq(users.userId, userId), eq(users.publicId, signIn.publicId)))
    const [row] = await db.update(userIdentities).set(fields).where(and(
      eq(userIdentities.userId, userId),
      eq(userIdentities.provider, provider),
      eq(userIdentities.providerUserId, identity.providerUserId),
      exists(owner),
    )).returning()
    if (!row)
      throw new Error('Sign-in method changed. Please sign in again.')
    return rowToIdentity(row)
  }

  const [row] = await db.insert(userIdentities).values({
    ...fields,
    userId,
    provider,
    providerUserId: identity.providerUserId,
    linkedAt: now,
  }).onConflictDoUpdate({
    target: [userIdentities.provider, userIdentities.providerUserId],
    set: fields,
    setWhere: eq(userIdentities.userId, userId),
  }).returning()
  if (!row)
    throw new Error('This sign-in method belongs to another account.')
  return rowToIdentity(row)
}

export async function disconnectIdentity(
  db: ReturnType<typeof useDrizzle>,
  account: { userId: number, publicId: string },
  provider: AuthProviderId,
  features?: Partial<ProSaasFeatures>,
): Promise<{ ok: boolean, reason?: 'last_identity' | 'not_found' }> {
  const { userId, publicId } = account
  const owner = and(eq(users.userId, userId), eq(users.publicId, publicId))
  const target = and(eq(userIdentities.userId, userId), eq(userIdentities.provider, provider))
  const currentOwner = db.select({ id: users.userId }).from(users).where(owner)
  const other = provider === 'google' ? 'github' : 'google'
  const enabled = proSaasFeatureEnabled(features, other === 'github' ? 'githubSignIn' : 'googleSignIn')
  const another = db.select({ id: userIdentities.userId }).from(userIdentities).where(and(
    eq(userIdentities.userId, userId),
    enabled ? eq(userIdentities.provider, other) : sql`0`,
  ))
  const subject = db.select({ sub: userIdentities.providerUserId }).from(userIdentities).where(target)

  // D1 commits both changes together. Check for another provider inside the
  // delete so two concurrent requests cannot remove the last sign-in method.
  // The legacy column is unique and required, even after disconnection.
  const [, removed] = await db.batch([
    db.update(users)
      .set({
        sub: sql`CASE WHEN ${inArray(users.sub, subject)} THEN ${`unlinked:${crypto.randomUUID()}`} ELSE ${users.sub} END`,
        signInRevision: sql`${users.signInRevision} + 1`,
      })
      .where(and(owner, exists(subject), exists(another))),
    db.delete(userIdentities).where(and(target, exists(currentOwner), exists(another))).returning({ id: userIdentities.userId }),
  ])
  if (removed.length)
    return { ok: true }
  const remaining = await db.select({ id: userIdentities.userId }).from(userIdentities).where(and(target, exists(currentOwner))).get()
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
  if (provider === 'github') {
    // Preserve the original sign-in before adding the first linked provider.
    // Do not infer a verified email from a legacy profile.
    await db.run(sql`
      INSERT INTO user_identities (user_id, provider, provider_user_id, linked_at)
      SELECT user_id, 'google', sub, unixepoch() FROM users
      WHERE user_id = ${userId} AND sub NOT LIKE 'unlinked:%'
        AND NOT EXISTS (SELECT 1 FROM user_identities WHERE user_id = ${userId})
    `)
  }
  const row = await upsertIdentity(db, { userId, provider, identity })
  return { ok: true, identity: row }
}
