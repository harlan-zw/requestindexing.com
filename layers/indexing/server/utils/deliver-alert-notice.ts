import type { AlertDeliveryOutboxRow, IndexingAlertRuleRow } from '#layers/pro-saas/server/database'
import type { NotificationDispatchDeps, NotificationDispatchOutcome } from '#layers/pro-saas/server/utils/notifications/dispatch'
import { eq, inArray } from 'drizzle-orm'
import { indexingAlertRules, teams, users } from '#layers/pro-saas/server/database'
import { dispatchNotification } from '#layers/pro-saas/server/utils/notifications/dispatch'
import { normalizeAlertRuleChannels } from '../../shared/alert-triggers'
import {
  alertDeliveryIdentity,
  alertsWithRealtimeChannels,
  cancelStaleAlertOutboxRows,
  claimAlertOutbox,
  combineAlertOutboxEmailIdentity,
  loadDispatchableAlertOutboxRows,
  markAlertOutboxDispatched,
  markAlertOutboxRealtimeSentPendingEmail,
  releaseAlertOutboxToPending,
  teamsInAlertEmailCooldown,
} from './alert-delivery-outbox'
import { claimAlertIncidentForDelivery, finishAlertIncidentDelivery } from './alert-incident-claims'

type Db = ReturnType<typeof useDrizzle>

const D1_RULE_CHUNK_SIZE = 40

export interface DispatchOutboxSweepReport {
  cancelled: number
  dispatched: number
  deferred: number
  failed: number
}

interface TeamOwnerContact {
  userId: number
  email: string
}

async function resolveTeamOwnerContact(db: Db, teamId: number): Promise<TeamOwnerContact | null> {
  const team = await db.select({ ownerId: teams.ownerId })
    .from(teams)
    .where(eq(teams.teamId, teamId))
    .get()
  if (!team?.ownerId)
    return null
  const owner = await db.select({ userId: users.userId, email: users.email })
    .from(users)
    .where(eq(users.userId, team.ownerId))
    .get()
  if (!owner?.email)
    return null
  return { userId: owner.userId, email: owner.email }
}

async function loadAlertRulesByIds(db: Db, ruleIds: string[]): Promise<Map<string, IndexingAlertRuleRow>> {
  const uniqueIds = [...new Set(ruleIds)]
  const ruleById = new Map<string, IndexingAlertRuleRow>()
  for (let i = 0; i < uniqueIds.length; i += D1_RULE_CHUNK_SIZE) {
    const chunk = uniqueIds.slice(i, i + D1_RULE_CHUNK_SIZE)
    const rows = await db.select()
      .from(indexingAlertRules)
      .where(inArray(indexingAlertRules.id, chunk))
      .all()
    for (const row of rows)
      ruleById.set(row.id, row)
  }
  return ruleById
}

function buildAlertEmailContent(rows: readonly AlertDeliveryOutboxRow[], baseUrl: string): { subject: string, textBody: string } {
  const cleanBase = baseUrl.replace(/\/+$/u, '')
  const manageUrl = `${cleanBase}/pro/dashboard/settings/notifications`

  if (rows.length === 1) {
    const row = rows[0]!
    const sitePrefix = row.payload.siteUrl ? `[${row.payload.siteUrl}] ` : ''
    const subject = `${sitePrefix}${row.payload.label}`
    const lines = [
      row.payload.reason,
      ...(row.payload.finding ? ['', row.payload.finding] : []),
      ...(row.payload.evidence?.length
        ? ['', ...row.payload.evidence.map(item => `- ${item.label}: ${item.value}${item.secondary ? ` (${item.secondary})` : ''}`)]
        : []),
      '',
      `View details: ${row.payload.link}`,
      `Manage indexing alerts: ${manageUrl}`,
      '',
      'Request Indexing',
    ]
    return { subject, textBody: lines.join('\n') }
  }

  const sites = [...new Set(rows.map(r => r.payload.siteUrl).filter(Boolean))]
  const subject = sites.length === 1
    ? `[${sites[0]}] ${rows.length} indexing alerts`
    : `${rows.length} indexing alerts across your Sites`

  const sections = rows.map((row) => {
    const heading = row.payload.siteUrl ? `${row.payload.siteUrl}: ${row.payload.label}` : row.payload.label
    const evidenceLines = (row.payload.evidence ?? [])
      .slice(0, 3)
      .map(item => `  - ${item.label}: ${item.value}${item.secondary ? ` (${item.secondary})` : ''}`)
    return [
      heading,
      row.payload.reason,
      ...(row.payload.finding ? [row.payload.finding] : []),
      ...evidenceLines,
      `Open: ${row.payload.link}`,
    ].join('\n')
  })

  const textBody = [
    `${rows.length} indexing alerts fired for your Team:`,
    '',
    sections.join('\n\n'),
    '',
    `Manage indexing alerts: ${manageUrl}`,
    '',
    'Request Indexing',
  ].join('\n')

  return { subject, textBody }
}

async function deliverRealtimeChannelsForRow(
  row: AlertDeliveryOutboxRow,
  rule: IndexingAlertRuleRow,
  ownerUserId: number,
  dispatchDeps: NotificationDispatchDeps,
): Promise<NotificationDispatchOutcome[]> {
  const channels = normalizeAlertRuleChannels(rule.channels)
  const outcomes: NotificationDispatchOutcome[] = []
  const referenceId = alertDeliveryIdentity({ alertId: row.alertId, episodeId: row.episodeId })
  const title = row.payload.siteUrl ? `${row.payload.siteUrl}: ${row.payload.label}` : row.payload.label

  if (channels.discord && channels.discordWebhookUrl) {
    outcomes.push(await dispatchNotification({
      channel: 'discord',
      userId: ownerUserId,
      teamId: row.teamId,
      type: 'alert_notice',
      category: 'alerts',
      presetIds: [row.payload.presetId],
      referenceType: 'alert',
      referenceId,
      webhookUrl: channels.discordWebhookUrl,
      embeds: [{
        title,
        description: [row.payload.reason, row.payload.finding].filter(Boolean).join('\n\n'),
        url: row.payload.link,
        color: 0xD97706,
        fields: (row.payload.evidence ?? []).slice(0, 5).map(item => ({
          name: item.label,
          value: item.secondary ? `${item.value} (${item.secondary})` : item.value,
          inline: false,
        })),
        footer: { text: 'Request Indexing' },
      }],
      metadata: { alertId: row.alertId, episodeId: row.episodeId, siteId: row.siteId, presetId: row.payload.presetId },
    }, dispatchDeps))
  }

  if (channels.slack && channels.slackWebhookUrl) {
    const lines = [
      `*${title}*`,
      row.payload.reason,
      ...(row.payload.finding ? [row.payload.finding] : []),
      ...(row.payload.evidence ?? []).slice(0, 5).map(item => `• ${item.label}: ${item.value}${item.secondary ? ` (${item.secondary})` : ''}`),
      `<${row.payload.link}|Open in Request Indexing>`,
    ]
    outcomes.push(await dispatchNotification({
      channel: 'slack',
      userId: ownerUserId,
      teamId: row.teamId,
      type: 'alert_notice',
      category: 'alerts',
      presetIds: [row.payload.presetId],
      referenceType: 'alert',
      referenceId,
      webhookUrl: channels.slackWebhookUrl,
      text: lines.join('\n'),
      metadata: { alertId: row.alertId, episodeId: row.episodeId, siteId: row.siteId, presetId: row.payload.presetId },
    }, dispatchDeps))
  }

  if (channels.webhook && channels.webhookUrl) {
    outcomes.push(await dispatchNotification({
      channel: 'webhook',
      userId: ownerUserId,
      teamId: row.teamId,
      type: 'alert_notice',
      category: 'alerts',
      presetIds: [row.payload.presetId],
      referenceType: 'alert',
      referenceId,
      url: channels.webhookUrl,
      secret: channels.webhookSecret,
      eventType: `indexing.alert.${row.payload.presetId}`,
      payload: {
        event: `indexing.alert.${row.payload.presetId}`,
        alertId: row.alertId,
        episodeId: row.episodeId,
        siteId: row.siteId,
        siteUrl: row.payload.siteUrl ?? null,
        label: row.payload.label,
        reason: row.payload.reason,
        finding: row.payload.finding ?? null,
        evidence: row.payload.evidence ?? [],
        link: row.payload.link,
        occurredAt: (dispatchDeps.now ?? new Date()).toISOString(),
      },
      metadata: { alertId: row.alertId, episodeId: row.episodeId, siteId: row.siteId, presetId: row.payload.presetId },
    }, dispatchDeps))
  }

  return outcomes
}

function summarizeDeliveryOutcomes(outcomes: readonly NotificationDispatchOutcome[]): 'sent' | 'skipped' | 'retry' | 'failed' {
  if (outcomes.some(o => o.status === 'failed' && !o.terminal))
    return 'retry'
  if (outcomes.some(o => o.status === 'sent' || (o.status === 'skipped' && o.reason === 'idempotent-replay')))
    return 'sent'
  if (outcomes.some(o => o.status === 'failed'))
    return 'failed'
  return 'skipped'
}

/**
 * Sweep the alert delivery outbox:
 * 1. Cancel rows whose rule was disabled, incident resolved, or Site removed.
 * 2. Group pending rows per `(teamId, deliveryPhase)`.
 * 3. Enforce max 1 combined alert email per Team per 24h (`teamsInAlertEmailCooldown`),
 *    while allowing real-time Slack/Discord/Webhook channels to dispatch immediately.
 *    Dual-channel rules keep their email leg pending during cooldown without losing
 *    the email or double-sending real-time alerts.
 * 4. Coalesce multiple email rows for the same Team into one combined email.
 */
export async function dispatchPendingAlertOutbox(
  deps: NotificationDispatchDeps & { baseUrl: string },
): Promise<DispatchOutboxSweepReport> {
  const now = deps.now ?? new Date()
  const db = deps.db
  const cancelled = await cancelStaleAlertOutboxRows(db, { now })
  const rows = await loadDispatchableAlertOutboxRows(db, { now })
  if (!rows.length)
    return { cancelled, dispatched: 0, deferred: 0, failed: 0 }

  // Group fresh pending rows per (teamId, deliveryPhase); retries keep their pinned emailEventKey.
  const groups = new Map<string, { combine: boolean, teamId: number, rows: AlertDeliveryOutboxRow[] }>()
  for (const row of rows) {
    const ownIdentity = alertDeliveryIdentity(row)
    const combine = row.emailEventKey === ownIdentity && row.state === 'pending'
    const key = combine
      ? `fresh:${row.teamId}:${row.payload.deliveryPhase}`
      : `existing:${row.teamId}:${row.emailEventKey}`
    const existing = groups.get(key) ?? { combine, teamId: row.teamId, rows: [] }
    existing.rows.push(row)
    groups.set(key, existing)
  }

  const freshTeamIds = [...new Set([...groups.values()].filter(g => g.combine).map(g => g.teamId))]
  const coolingTeams = await teamsInAlertEmailCooldown(db, freshTeamIds, { now })
  const coolingAlertIds = [...groups.values()]
    .filter(g => g.combine && coolingTeams.has(g.teamId))
    .flatMap(g => g.rows.map(r => r.alertId))
  const realtimeAlerts = coolingAlertIds.length
    ? await alertsWithRealtimeChannels(db, coolingAlertIds)
    : new Set<string>()

  let dispatched = 0
  let deferred = 0
  let failed = 0

  for (const group of groups.values()) {
    try {
      const teamIsCooling = group.combine && coolingTeams.has(group.teamId)
      let dispatchable = group.rows
      if (teamIsCooling) {
        // Real-time Slack/Discord/Webhook alerts go immediately (once per episode);
        // email-only rows and dual-channel rows whose real-time leg already sent
        // wait for the Team's next 24h email window.
        dispatchable = group.rows.filter(row => realtimeAlerts.has(row.alertId) && row.realtimeDispatchedAt == null)
        deferred += group.rows.length - dispatchable.length
        if (!dispatchable.length)
          continue
      }

      if (group.combine && !teamIsCooling && dispatchable.length > 1)
        await combineAlertOutboxEmailIdentity(db, dispatchable, { now })

      const claims = []
      for (const row of dispatchable) {
        const claim = await claimAlertOutbox(db, { alertId: row.alertId, episodeId: row.episodeId }, { now })
        if (claim)
          claims.push(claim)
      }
      if (!claims.length)
        continue

      const ruleById = await loadAlertRulesByIds(db, claims.map(c => c.row.alertId))

      const owner = await resolveTeamOwnerContact(db, group.teamId)
      if (!owner) {
        for (const claim of claims)
          await releaseAlertOutboxToPending(db, claim, 'team-owner-missing', { now })
        failed += claims.length
        continue
      }

      // Fence each incident episode before crossing any provider boundary.
      const activeClaims: Array<{
        outboxClaim: typeof claims[number]
        incidentClaim: Extract<Awaited<ReturnType<typeof claimAlertIncidentForDelivery>>, { _tag: 'claimed' }>
        rule: IndexingAlertRuleRow
      }> = []

      for (const outboxClaim of claims) {
        const rule = ruleById.get(outboxClaim.row.alertId)
        if (!rule || rule.disabled)
          continue
        const incidentClaim = await claimAlertIncidentForDelivery(db, {
          alertId: outboxClaim.row.alertId,
          eventKey: outboxClaim.row.eventKey,
          episodeId: outboxClaim.row.episodeId,
          claimToken: outboxClaim.row.incidentClaimToken,
        }, { now })
        if (incidentClaim._tag === 'claimed')
          activeClaims.push({ outboxClaim, incidentClaim, rule })
      }

      if (!activeClaims.length)
        continue

      const outcomesByKey = new Map<string, NotificationDispatchOutcome[]>()
      const emailSentKeys = new Set<string>()
      const recordOutcome = (row: AlertDeliveryOutboxRow, outcome: NotificationDispatchOutcome) => {
        const k = alertDeliveryIdentity(row)
        outcomesByKey.set(k, [...(outcomesByKey.get(k) ?? []), outcome])
      }

      // 1. One combined email for all non-cooling rows whose rule has email enabled.
      const emailEligible = teamIsCooling
        ? []
        : activeClaims.filter(entry => normalizeAlertRuleChannels(entry.rule.channels).email)

      if (emailEligible.length) {
        const emailRows = emailEligible.map(e => e.outboxClaim.row)
        const { subject, textBody } = buildAlertEmailContent(emailRows, deps.baseUrl)
        const referenceId = emailRows[0]!.emailEventKey
        const emailOutcome = await dispatchNotification({
          channel: 'email',
          userId: owner.userId,
          teamId: group.teamId,
          type: 'alert_notice',
          category: 'alerts',
          presetIds: [...new Set(emailRows.map(r => r.payload.presetId))],
          referenceType: 'alert',
          referenceId,
          to: owner.email,
          subject,
          textBody,
          metadata: {
            combinedCount: emailRows.length,
            alertIds: emailRows.map(r => r.alertId),
            siteIds: emailRows.map(r => r.siteId).filter(Boolean),
          },
        }, deps)

        for (const entry of emailEligible) {
          recordOutcome(entry.outboxClaim.row, emailOutcome)
          if (emailOutcome.status === 'sent')
            emailSentKeys.add(alertDeliveryIdentity(entry.outboxClaim.row))
        }
      }

      // 2. Per-rule real-time channels (Discord, Slack, Webhook), skipping rows
      // whose real-time leg was already delivered during an earlier cooldown sweep.
      for (const entry of activeClaims) {
        if (entry.outboxClaim.row.realtimeDispatchedAt != null)
          continue
        const realtimeOutcomes = await deliverRealtimeChannelsForRow(
          entry.outboxClaim.row,
          entry.rule,
          owner.userId,
          deps,
        )
        for (const outcome of realtimeOutcomes)
          recordOutcome(entry.outboxClaim.row, outcome)
      }

      // 3. Settle outbox rows, incident claims, and rule timestamps.
      for (const entry of activeClaims) {
        const k = alertDeliveryIdentity(entry.outboxClaim.row)
        const rowOutcomes = outcomesByKey.get(k) ?? []
        const summary = summarizeDeliveryOutcomes(rowOutcomes)
        const channels = normalizeAlertRuleChannels(entry.rule.channels)

        if (summary === 'retry') {
          const firstFailure = rowOutcomes.find(o => o.status === 'failed')
          const reason = firstFailure?.status === 'failed' ? firstFailure.error : 'delivery-retry'
          await finishAlertIncidentDelivery(db, entry.incidentClaim, 'failed', { now })
          await releaseAlertOutboxToPending(db, entry.outboxClaim, reason, { now })
          await db.update(indexingAlertRules)
            .set({ lastFailedAt: now, lastFailureReason: reason, updatedAt: now })
            .where(eq(indexingAlertRules.id, entry.rule.id))
          failed++
          continue
        }

        // Dual-channel rule firing during email cooldown: real-time leg is done,
        // keep the outbox row pending and incident queued until cooldown expires.
        if (teamIsCooling && channels.email) {
          await finishAlertIncidentDelivery(db, entry.incidentClaim, 'queued', { now })
          await markAlertOutboxRealtimeSentPendingEmail(db, entry.outboxClaim, { now })
          if (summary === 'sent') {
            await db.update(indexingAlertRules)
              .set({ lastSentAt: now, lastFailedAt: null, lastFailureReason: null, updatedAt: now })
              .where(eq(indexingAlertRules.id, entry.rule.id))
          }
          dispatched++
          deferred++
          continue
        }

        const incidentOutcome = summary === 'failed' ? 'undeliverable' : summary
        await finishAlertIncidentDelivery(db, entry.incidentClaim, incidentOutcome, { now })
        await markAlertOutboxDispatched(db, entry.outboxClaim, {
          now,
          emailSent: emailSentKeys.has(k),
          realtimeDispatched: true,
        })
        if (summary === 'sent') {
          await db.update(indexingAlertRules)
            .set({ lastSentAt: now, lastFailedAt: null, lastFailureReason: null, updatedAt: now })
            .where(eq(indexingAlertRules.id, entry.rule.id))
        }
        else if (summary === 'failed') {
          const firstFailure = rowOutcomes.find(o => o.status === 'failed')
          const reason = firstFailure?.status === 'failed' ? firstFailure.error : 'delivery-failed'
          await db.update(indexingAlertRules)
            .set({ lastFailedAt: now, lastFailureReason: reason, updatedAt: now })
            .where(eq(indexingAlertRules.id, entry.rule.id))
        }
        dispatched++
      }
    }
    catch {
      failed += group.rows.length
    }
  }

  return { cancelled, dispatched, deferred, failed }
}
