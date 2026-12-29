import { defineProApiHandler } from '#layers/pro-saas/server/utils/handler'
import { ProError } from '#layers/pro-saas/shared/errors'
import { monthlySummaryOptInSchema, summarizeIndexingAlertRule } from '../../../../shared/alert-triggers'
import { enableSiteMonthlySummary } from '../../../utils/site-monthly-summary'

export default defineProApiHandler(
  { team: { ability: 'write-data' }, body: monthlySummaryOptInSchema },
  async ({ db, caller, team, body }) => {
    const outcome = await enableSiteMonthlySummary(db, {
      teamId: team.team.teamId,
      userId: caller.user.id,
      siteId: body.siteId,
    })

    if (outcome._tag === 'SiteNotFound')
      throw new ProError('not_found', { message: 'Site not found in this Team.' })

    return {
      status: outcome._tag === 'Created' ? 'created' : 'covered',
      rule: {
        id: outcome.rule.id,
        publicId: outcome.rule.publicId,
        name: outcome.rule.name,
        siteId: outcome.rule.siteId,
        summary: summarizeIndexingAlertRule(outcome.rule.presetId, outcome.rule.params),
        nextSendAt: outcome.rule.nextSendAt ? outcome.rule.nextSendAt.toISOString() : null,
      },
    }
  },
)
