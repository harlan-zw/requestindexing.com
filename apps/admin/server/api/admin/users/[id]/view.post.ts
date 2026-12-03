import { desc, eq } from 'drizzle-orm'
import { createError, getRouterParam, setHeader } from 'h3'
import { z } from 'zod'
import { buildSessionUser } from '#layers/pro-saas-auth/server/utils/auth/session'
import { userIdentities, users } from '#layers/pro-saas/server/database'
import { ADMIN_VIEW_LIFETIME_MS } from '#layers/pro-saas/shared/admin-view-policy'
import { isAdminEmail, requireAdminAuth } from '../../../../utils/admin'

const userIdSchema = z.string().regex(/^[1-9]\d{0,14}$/).transform(Number)

export default defineEventHandler(async (event) => {
  const admin = await requireAdminAuth(event)
  setHeader(event, 'Cache-Control', 'private, no-store')

  const parsed = userIdSchema.safeParse(getRouterParam(event, 'id'))
  if (!parsed.success)
    throw createError({ statusCode: 400, message: 'Choose a valid user.' })

  const db = useDrizzle(event)
  const target = await db.select({
    userId: users.userId,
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

  const expiresAt = Date.now() + ADMIN_VIEW_LIFETIME_MS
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

  await setUserSession(event, {
    user: sessionUser,
    readOnly: true,
    secure: {
      adminView: {
        actorEmail: admin.user!.email!,
        targetUserId: target.userId,
        expiresAt,
      },
    },
  })

  return { userId: target.userId, expiresAt }
})
