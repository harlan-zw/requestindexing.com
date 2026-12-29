import type { IndexingAlertRuleRow } from '#layers/pro-saas/server/database'
import { desc, eq } from 'drizzle-orm'
import { indexingAlertRules, indexingDigests, sites, teams, users } from '#layers/pro-saas/server/database'
import { defineProApiHandler } from '#layers/pro-saas/server/utils/handler'
import { normalizeAlertRuleChannels, summarizeIndexingAlertRule } from '../../../../shared/alert-triggers'
import { buildDigestShareUrl } from '../../../utils/deliver-indexing-digest'

function serializeRule(rule: IndexingAlertRuleRow) {
  const channels = normalizeAlertRuleChannels(rule.channels)
  return {
    id: rule.id,
    publicId: rule.publicId,
    teamId: rule.teamId,
    siteId: rule.siteId,
    name: rule.name,
    presetId: rule.presetId,
    kind: rule.kind,
    params: rule.params,
    summary: summarizeIndexingAlertRule(rule.presetId, rule.params),
    channels: {
      email: Boolean(channels.email),
      discord: Boolean(channels.discord),
      hasDiscordWebhook: Boolean(channels.discordWebhookUrl),
      slack: Boolean(channels.slack),
      hasSlackWebhook: Boolean(channels.slackWebhookUrl),
      webhook: Boolean(channels.webhook),
      hasWebhookUrl: Boolean(channels.webhookUrl),
      hasWebhookSecret: Boolean(channels.webhookSecret),
    },
    disabled: rule.disabled,
    nextSendAt: rule.nextSendAt ? rule.nextSendAt.toISOString() : null,
    lastEvaluatedAt: rule.lastEvaluatedAt ? rule.lastEvaluatedAt.toISOString() : null,
    lastSentAt: rule.lastSentAt ? rule.lastSentAt.toISOString() : null,
    lastFailedAt: rule.lastFailedAt ? rule.lastFailedAt.toISOString() : null,
    lastFailureReason: rule.lastFailureReason,
    createdAt: rule.createdAt.toISOString(),
  }
}

export default defineProApiHandler({ team: { ability: 'read-data' } }, async ({ event, db, team }) => {
  const config = useRuntimeConfig()
  const origin = getRequestURL(event).origin || config.public.baseUrl

  const [rules, digests, teamSites, teamRow] = await Promise.all([
    db.select()
      .from(indexingAlertRules)
      .where(eq(indexingAlertRules.teamId, team.team.teamId))
      .orderBy(desc(indexingAlertRules.createdAt))
      .all(),
    db.select()
      .from(indexingDigests)
      .where(eq(indexingDigests.teamId, team.team.teamId))
      .orderBy(desc(indexingDigests.generatedAt))
      .limit(20)
      .all(),
    db.select({ id: sites.id, publicId: sites.publicId, domain: sites.domain, property: sites.property })
      .from(sites)
      .where(eq(sites.teamId, team.team.teamId))
      .all(),
    db.select({ ownerId: teams.ownerId })
      .from(teams)
      .where(eq(teams.teamId, team.team.teamId))
      .get(),
  ])

  const owner = teamRow?.ownerId
    ? await db.select({ email: users.email }).from(users).where(eq(users.userId, teamRow.ownerId)).get()
    : null

  return {
    rules: rules.map(serializeRule),
    digests: digests.map(d => ({
      id: d.id,
      publicId: d.publicId,
      siteId: d.siteId,
      period: d.period,
      periodLabel: d.periodLabel,
      scopeLabel: d.payload.scopeLabel,
      generatedAt: d.generatedAt.toISOString(),
      sentAt: d.sentAt ? d.sentAt.toISOString() : null,
      deliveryStatus: d.deliveryStatus,
      shareUrl: buildDigestShareUrl(origin, d),
      totals: d.payload.totals,
    })),
    sites: teamSites,
    ownerEmail: owner?.email ?? null,
    canEdit: team.can('write-data'),
  }
})
