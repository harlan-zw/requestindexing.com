import { and, eq, or } from 'drizzle-orm'
import { indexingAlertRules } from '#layers/pro-saas/server/database'
import { defineProApiHandler } from '#layers/pro-saas/server/utils/handler'
import { ProError } from '#layers/pro-saas/shared/errors'

export default defineProApiHandler(
  { team: { ability: 'write-data' } },
  async ({ event, db, team }) => {
    const idParam = getRouterParam(event, 'id')
    if (!idParam)
      throw new ProError('validation_failed', { message: 'Missing alert rule id.' })

    const deleted = await db.delete(indexingAlertRules)
      .where(and(
        eq(indexingAlertRules.teamId, team.team.teamId),
        or(eq(indexingAlertRules.id, idParam), eq(indexingAlertRules.publicId, idParam)),
      ))
      .returning({ id: indexingAlertRules.id })

    if (!deleted.length)
      throw new ProError('not_found', { message: 'Alert rule not found.' })

    return { ok: true, id: deleted[0]!.id }
  },
)
