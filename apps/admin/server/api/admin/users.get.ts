import { users } from '#layers/pro-saas/server/database'
import { requireAdminOrApiKey } from '../../utils/admin'

export default defineEventHandler(async (e) => {
  await requireAdminOrApiKey(e)
  const db = useDrizzle(e)
  return db.select({
    userId: users.userId,
    publicId: users.publicId,
    name: users.name,
    email: users.email,
    avatar: users.avatar,
    lastLogin: users.lastLogin,
    currentTeamId: users.currentTeamId,
    gscdumpUserId: users.gscdumpUserId,
    source: users.source,
    onboardingCompletedAt: users.onboardingCompletedAt,
    onboardingAnswers: users.onboardingAnswers,
    onboardingAnswersClosedAt: users.onboardingAnswersClosedAt,
    createdAt: users.createdAt,
    updatedAt: users.updatedAt,
  }).from(users).all()
})
