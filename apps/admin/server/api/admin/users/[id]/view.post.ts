import { desc, eq } from 'drizzle-orm'
import { createError, getRouterParam, setHeader } from 'h3'
import { z } from 'zod'
import { buildSessionUser } from '#layers/pro-saas-auth/server/utils/auth/session'
import { adminEvents, userIdentities, users } from '#layers/pro-saas/server/database'
import { ADMIN_VIEW_LIFETIME_MS } from '#layers/pro-saas/shared/admin-view-policy'
import { isAdminEmail, requireAdminOrApiKey } from '../../../../utils/admin'

const userIdSchema = z.string().regex(/^[1-9]\d{0,14}$/).transform(Number)

export default defineEventHandler(async (event) => {
  const admin = await requireAdminOrApiKey(event)
  setHeader(event, 'Cache-Control', 'private, no-store')

  const parsed = userIdSchema.safeParse(getRouterParam(event, 'id'))
  if (!parsed.success)
    throw createError({ statusCode: 400, message: 'Choose a valid user.' })

  const db = useDrizzle(event)
  const target = await db.select({
    userId: users.userId,
    publicId: users.publicId,
    signInRevision: users.signInRevision,
    email: users.email,
    name: users.name,
    avatar: users.avatar,
    currentTeamId: users.currentTeamId,
  }).from(users).where(eq(users.userId, parsed.data)).get()

  if (!target)
    throw createError({ statusCode: 404, message: 'User not found' })

  const primaryIdentity = await db.select()
    .from(userIdentities)
    .where(eq(userIdentities.userId, target.userId))
    .orderBy(desc(userIdentities.lastUsedAt))
    .get()

  const targetEmail = primaryIdentity?.email ?? target.email
  if (isAdminEmail(targetEmail) || isAdminEmail(target.email))
    throw createError({ statusCode: 403, message: 'Admin access required' })

  const now = Date.now()
  const expiresAt = now + ADMIN_VIEW_LIFETIME_MS
  const sessionUser = primaryIdentity
    ? buildSessionUser({ id: target.userId, currentTeamId: target.currentTeamId }, primaryIdentity)
    : {
        id: target.userId,
        email: target.email,
        name: target.name,
        avatarUrl: target.avatar || null,
        authProvider: 'google' as const,
        currentTeamId: target.currentTeamId,
      }

  const adminView = admin._tag === 'Session'
    ? {
        actorEmail: admin.email,
        targetUserId: target.userId,
        expiresAt,
      }
    : {
        actor: admin.actor,
        targetUserId: target.userId,
        expiresAt,
      }

  await db.insert(adminEvents).values({
    actorUserId: admin._tag === 'Session' ? (admin.userId ?? null) : null,
    kind: 'user_view.started',
    targetType: 'user',
    targetId: String(target.userId),
    metadata: JSON.stringify({
      actor: admin._tag === 'Session' ? admin.email : admin.actor,
      expiresAt,
    }),
    createdAt: now,
  })

  await replaceUserSession(event, {
    user: sessionUser,
    readOnly: true,
    secure: {
      accountPublicId: target.publicId,
      signInRevision: target.signInRevision,
      adminView,
    },
  })

  return { ok: true as const, userId: target.userId, expiresAt, readOnly: true as const }
})
