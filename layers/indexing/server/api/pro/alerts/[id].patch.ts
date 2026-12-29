import { and, eq, or } from 'drizzle-orm'
import { indexingAlertRules, sites } from '#layers/pro-saas/server/database'
import { defineProApiHandler } from '#layers/pro-saas/server/utils/handler'
import { ProError } from '#layers/pro-saas/shared/errors'
import {
  hasAnyChannel,
  nextMonthlyDigestSendAt,
  normalizeAlertRuleChannels,
  normalizeIndexingAlertParams,
  summarizeIndexingAlertRule,
  updateIndexingAlertRuleSchema,
} from '../../../../shared/alert-triggers'

export default defineProApiHandler(
  { team: { ability: 'write-data' }, body: updateIndexingAlertRuleSchema },
  async ({ event, db, team, body }) => {
    const idParam = getRouterParam(event, 'id')
    if (!idParam)
      throw new ProError('validation_failed', { message: 'Missing alert rule id.' })

    const existing = await db.select()
      .from(indexingAlertRules)
      .where(and(
        eq(indexingAlertRules.teamId, team.team.teamId),
        or(eq(indexingAlertRules.id, idParam), eq(indexingAlertRules.publicId, idParam)),
      ))
      .get()
    if (!existing)
      throw new ProError('not_found', { message: 'Alert rule not found.' })

    let nextSiteId = existing.siteId
    if (body.siteId !== undefined) {
      if (body.siteId === null) {
        nextSiteId = null
      }
      else {
        const site = await db.select({ id: sites.id })
          .from(sites)
          .where(and(
            eq(sites.teamId, team.team.teamId),
            or(eq(sites.id, body.siteId), eq(sites.publicId, body.siteId)),
          ))
          .get()
        if (!site)
          throw new ProError('not_found', { message: 'Site not found in this Team.' })
        nextSiteId = site.id
      }
    }

    // Preserve stored webhookSecret unless the caller supplies a replacement or disables webhooks.
    const nextChannels = body.channels
      ? normalizeAlertRuleChannels({
          ...body.channels,
          webhookSecret: body.channels.webhookSecret !== undefined
            ? body.channels.webhookSecret
            : existing.channels.webhookSecret,
        })
      : existing.channels

    if (!hasAnyChannel(nextChannels)) {
      throw new ProError('validation_failed', {
        message: 'Turn on at least one delivery channel (Email, Discord, Slack, or Webhook).',
      })
    }

    const now = new Date()
    const nextParams = body.params
      ? normalizeIndexingAlertParams(existing.presetId, { ...existing.params, ...body.params })
      : existing.params
    const nextDisabled = body.disabled ?? existing.disabled

    const [updated] = await db.update(indexingAlertRules)
      .set({
        name: body.name ?? existing.name,
        siteId: nextSiteId,
        params: nextParams,
        channels: nextChannels,
        disabled: nextDisabled,
        nextSendAt: existing.kind === 'cadence' && !nextDisabled
          ? nextMonthlyDigestSendAt(nextParams, now)
          : existing.nextSendAt,
        updatedAt: now,
      })
      .where(eq(indexingAlertRules.id, existing.id))
      .returning()

    const rule = updated!
    return {
      rule: {
        id: rule.id,
        publicId: rule.publicId,
        siteId: rule.siteId,
        name: rule.name,
        presetId: rule.presetId,
        kind: rule.kind,
        params: rule.params,
        summary: summarizeIndexingAlertRule(rule.presetId, rule.params),
        disabled: rule.disabled,
        nextSendAt: rule.nextSendAt ? rule.nextSendAt.toISOString() : null,
      },
    }
  },
)
