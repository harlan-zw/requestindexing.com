import { and, eq, or } from 'drizzle-orm'
import { indexingAlertRules, sites } from '#layers/pro-saas/server/database'
import { defineProApiHandler } from '#layers/pro-saas/server/utils/handler'
import { ProError } from '#layers/pro-saas/shared/errors'
import {
  createIndexingAlertRuleSchema,
  hasAnyChannel,
  INDEXING_ALERT_PRESETS,
  nextMonthlyDigestSendAt,
  normalizeAlertRuleChannels,
  normalizeIndexingAlertParams,
  summarizeIndexingAlertRule,
} from '../../../../shared/alert-triggers'

export default defineProApiHandler(
  { team: { ability: 'write-data' }, body: createIndexingAlertRuleSchema },
  async ({ db, caller, team, body }) => {
    const preset = INDEXING_ALERT_PRESETS[body.presetId]
    const channels = normalizeAlertRuleChannels(body.channels ?? { email: true })
    if (!hasAnyChannel(channels)) {
      throw new ProError('validation_failed', {
        message: 'Turn on at least one delivery channel (Email, Discord, Slack, or Webhook).',
      })
    }

    let resolvedSiteId: string | null = null
    let siteLabel: string | null = null
    if (body.siteId) {
      const site = await db.select({ id: sites.id, domain: sites.domain, property: sites.property })
        .from(sites)
        .where(and(
          eq(sites.teamId, team.team.teamId),
          or(eq(sites.id, body.siteId), eq(sites.publicId, body.siteId)),
        ))
        .get()
      if (!site)
        throw new ProError('not_found', { message: 'Site not found in this Team.' })
      resolvedSiteId = site.id
      siteLabel = site.domain || site.property
    }

    const now = new Date()
    const params = normalizeIndexingAlertParams(body.presetId, body.params)
    const defaultName = siteLabel ? `${preset.label} · ${siteLabel}` : preset.label

    const [created] = await db.insert(indexingAlertRules)
      .values({
        teamId: team.team.teamId,
        userId: caller.user.id,
        siteId: resolvedSiteId,
        name: body.name || defaultName,
        presetId: body.presetId,
        kind: preset.kind,
        params,
        channels,
        disabled: body.disabled ?? false,
        nextSendAt: preset.kind === 'cadence' ? nextMonthlyDigestSendAt(params, now) : null,
        createdAt: now,
        updatedAt: now,
      })
      .returning()

    const rule = created!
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
