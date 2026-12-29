import type { IndexingDigestRow } from '#layers/pro-saas/server/database'
import type { NotificationDispatchDeps, NotificationDispatchOutcome } from '#layers/pro-saas/server/utils/notifications/dispatch'
import type { IndexingDigestPayload, PublicDigestResponse } from '../../shared/digest-types'
import type { BuildIndexingDigestDeps } from './build-indexing-digest'
import { and, eq, or } from 'drizzle-orm'
import { indexingAlertRules, indexingDigests, teamMemberships, teams, users } from '#layers/pro-saas/server/database'
import { dispatchNotification } from '#layers/pro-saas/server/utils/notifications/dispatch'
import { nextMonthlyDigestSendAt, normalizeAlertRuleChannels, previousMonthPeriod } from '../../shared/alert-triggers'
import { buildIndexingDigestPayload } from './build-indexing-digest'

type Db = ReturnType<typeof useDrizzle>

const MONTHLY_DIGEST_RETRY_DELAY_MS = 60 * 60 * 1000

/** Constant-time string comparison via Web Crypto SHA-256 digests so lengths never leak. */
export async function timingSafeTokenEqual(provided: string, expected: string): Promise<boolean> {
  if (!provided || !expected)
    return false
  const encoder = new TextEncoder()
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(provided)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ])
  const bytesA = new Uint8Array(a)
  const bytesB = new Uint8Array(b)
  let diff = 0
  for (let i = 0; i < bytesA.length; i++)
    diff |= bytesA[i]! ^ bytesB[i]!
  return diff === 0
}

export function buildDigestShareUrl(baseUrl: string, digest: Pick<IndexingDigestRow, 'publicId' | 'shareToken'>): string {
  const cleanBase = baseUrl.replace(/\/+$/u, '')
  return `${cleanBase}/pro/digests/${encodeURIComponent(digest.publicId)}?token=${encodeURIComponent(digest.shareToken)}`
}

export async function readPublicOrTeamDigest(
  db: Db,
  input: {
    idOrPublic: string
    token?: string
    hasTeamAccess: (teamId: number) => boolean
  },
): Promise<PublicDigestResponse | null> {
  const row = await db.select()
    .from(indexingDigests)
    .where(or(eq(indexingDigests.id, input.idOrPublic), eq(indexingDigests.publicId, input.idOrPublic)))
    .get()
  if (!row)
    return null

  const teamAccess = input.hasTeamAccess(row.teamId)
  const tokenValid = Boolean(input.token && await timingSafeTokenEqual(input.token, row.shareToken))
  if (!teamAccess && !tokenValid)
    return null

  return {
    id: row.id,
    publicId: row.publicId,
    period: row.period,
    periodLabel: row.periodLabel,
    generatedAt: row.generatedAt.toISOString(),
    sentAt: row.sentAt ? row.sentAt.toISOString() : null,
    deliveryStatus: row.deliveryStatus,
    payload: row.payload,
    isPublicView: !teamAccess && tokenValid,
    ...(teamAccess ? { shareToken: row.shareToken } : {}),
  }
}

export function renderDigestEmailText(payload: IndexingDigestPayload, shareUrl: string, manageUrl: string): { subject: string, textBody: string } {
  const subject = `Indexing summary for ${payload.scopeLabel} (${payload.periodLabel})`
  const lines: string[] = [
    `${payload.periodLabel} indexing summary for ${payload.scopeLabel}`,
    '',
  ]

  if (payload.totals.measured) {
    const pct = payload.totals.indexedPercent !== null ? ` (${payload.totals.indexedPercent}%)` : ''
    const delta = payload.totals.indexedDelta !== null
      ? ` (${payload.totals.indexedDelta >= 0 ? '+' : ''}${payload.totals.indexedDelta.toLocaleString('en-US')} vs start of period)`
      : ''
    lines.push(`Indexed URLs: ${payload.totals.totalIndexed.toLocaleString('en-US')} of ${payload.totals.totalInspected.toLocaleString('en-US')} inspected${pct}${delta}`)
    lines.push(`Newly indexed: ${payload.totals.newlyIndexedCount.toLocaleString('en-US')}`)
    lines.push(`De-indexed: ${payload.totals.deindexedCount.toLocaleString('en-US')}`)
    lines.push(`Submissions accepted: ${payload.totals.submissionsIndexNowAccepted.toLocaleString('en-US')} IndexNow, ${payload.totals.submissionsGoogleAccepted.toLocaleString('en-US')} Google Indexing API`)
    lines.push(`Sitemap URLs: ${payload.totals.sitemapUrls.toLocaleString('en-US')} (${payload.totals.sitemapErrors} errors)`)
  }
  else {
    lines.push('Indexing data could not be measured for this period.')
  }

  for (const site of payload.sites.slice(0, 5)) {
    if (!site.measured)
      continue
    lines.push('')
    lines.push(`${site.domain}: ${site.indexedCount.toLocaleString('en-US')}/${site.inspectedCount.toLocaleString('en-US')} indexed`)
    if (site.deindexed.length) {
      lines.push('Recently de-indexed:')
      for (const item of site.deindexed.slice(0, 5))
        lines.push(`- ${item.url} (${item.googleReason || 'Not indexed'})`)
    }
  }

  lines.push('')
  lines.push(`View full shareable summary: ${shareUrl}`)
  lines.push(`Manage monthly summaries: ${manageUrl}`)
  lines.push('')
  lines.push('Request Indexing')

  return { subject, textBody: lines.join('\n') }
}

/**
 * Resolve an active recipient for a Team digest: use `ruleUserId` only if that
 * user is still the Team owner or holds an active Team membership; otherwise
 * fall back to the current Team owner so removed members never receive Team data.
 */
async function resolveActiveDigestRecipient(
  db: Db,
  teamId: number,
  ruleUserId: number | null,
): Promise<{ userId: number, email: string } | null> {
  const team = await db.select({ ownerId: teams.ownerId })
    .from(teams)
    .where(eq(teams.teamId, teamId))
    .get()
  if (!team?.ownerId)
    return null

  let recipientUserId = team.ownerId
  if (ruleUserId && ruleUserId !== team.ownerId) {
    const membership = await db.select({ userId: teamMemberships.userId })
      .from(teamMemberships)
      .where(and(eq(teamMemberships.teamId, teamId), eq(teamMemberships.userId, ruleUserId)))
      .get()
    if (membership)
      recipientUserId = ruleUserId
  }

  const recipient = await db.select({ userId: users.userId, email: users.email })
    .from(users)
    .where(eq(users.userId, recipientUserId))
    .get()
  if (recipient?.email)
    return { userId: recipient.userId, email: recipient.email }

  if (recipientUserId !== team.ownerId) {
    const owner = await db.select({ userId: users.userId, email: users.email })
      .from(users)
      .where(eq(users.userId, team.ownerId))
      .get()
    if (owner?.email)
      return { userId: owner.userId, email: owner.email }
  }
  return null
}

/**
 * Create a shareable on-demand indexing digest snapshot for a Site or Team.
 */
export async function createShareableIndexingDigest(
  deps: BuildIndexingDigestDeps & { baseUrl: string },
  input: { teamId: number, userId: number, siteId?: string | null, windowDays?: number },
): Promise<{ digest: IndexingDigestRow, shareUrl: string }> {
  const now = deps.now ?? new Date()
  const windowDays = input.windowDays ?? 28
  const endDate = now.toISOString().slice(0, 10)
  const startDate = new Date(Date.parse(`${endDate}T00:00:00Z`) - Math.max(0, windowDays - 1) * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
  const period = `snapshot-${endDate}-${crypto.randomUUID().slice(0, 8)}`
  const periodLabel = `Last ${windowDays} days`

  const payload = await buildIndexingDigestPayload(deps, {
    teamId: input.teamId,
    siteId: input.siteId ?? null,
    period,
    periodLabel,
    windowDays,
    startDate,
    endDate,
  })

  const [digest] = await deps.db.insert(indexingDigests)
    .values({
      teamId: input.teamId,
      userId: input.userId,
      siteId: input.siteId ?? null,
      ruleId: null,
      period,
      periodLabel,
      generatedAt: now,
      deliveryStatus: 'pending',
      payload,
    })
    .returning()

  return {
    digest: digest!,
    shareUrl: buildDigestShareUrl(deps.baseUrl, digest!),
  }
}

/**
 * Deliver one scheduled monthly indexing digest rule.
 * Reuses any existing digest row for `(ruleId, period)` so retries never create
 * duplicate rows or change the share link.
 */
export async function deliverScheduledMonthlyDigest(
  ruleId: string,
  deps: BuildIndexingDigestDeps & NotificationDispatchDeps & { baseUrl: string },
): Promise<{ status: 'sent' | 'skipped' | 'failed', digestId?: string }> {
  const now = deps.now ?? new Date()
  const rule = await deps.db.select()
    .from(indexingAlertRules)
    .where(eq(indexingAlertRules.id, ruleId))
    .get()
  if (!rule || rule.disabled || rule.presetId !== 'monthly-recap')
    return { status: 'skipped' }

  const recipient = await resolveActiveDigestRecipient(deps.db, rule.teamId, rule.userId)
  if (!recipient)
    return { status: 'skipped' }

  const { period, periodLabel, days, startDate, endDate } = previousMonthPeriod(now)

  let digest = await deps.db.select()
    .from(indexingDigests)
    .where(and(eq(indexingDigests.ruleId, rule.id), eq(indexingDigests.period, period)))
    .get()

  if (!digest) {
    const payload = await buildIndexingDigestPayload(deps, {
      teamId: rule.teamId,
      siteId: rule.siteId,
      period,
      periodLabel,
      windowDays: days,
      startDate,
      endDate,
    })
    const [inserted] = await deps.db.insert(indexingDigests)
      .values({
        teamId: rule.teamId,
        userId: recipient.userId,
        siteId: rule.siteId,
        ruleId: rule.id,
        period,
        periodLabel,
        generatedAt: now,
        deliveryStatus: 'pending',
        payload,
      })
      .onConflictDoNothing()
      .returning()
    digest = inserted ?? await deps.db.select()
      .from(indexingDigests)
      .where(and(eq(indexingDigests.ruleId, rule.id), eq(indexingDigests.period, period)))
      .get()
  }

  if (!digest)
    return { status: 'failed' }

  const shareUrl = buildDigestShareUrl(deps.baseUrl, digest)
  const manageUrl = `${deps.baseUrl.replace(/\/+$/u, '')}/pro/dashboard/settings/notifications`
  const channels = normalizeAlertRuleChannels(rule.channels)
  const { subject, textBody } = renderDigestEmailText(digest.payload, shareUrl, manageUrl)
  const outcomes: NotificationDispatchOutcome[] = []

  if (channels.email) {
    outcomes.push(await dispatchNotification({
      channel: 'email',
      userId: recipient.userId,
      teamId: rule.teamId,
      type: 'monthly_digest',
      category: 'reports',
      presetIds: ['monthly-recap'],
      referenceType: 'digest',
      referenceId: digest.id,
      to: recipient.email,
      subject,
      textBody,
      metadata: { digestId: digest.id, ruleId: rule.id, period },
    }, deps))
  }

  if (channels.discord && channels.discordWebhookUrl) {
    outcomes.push(await dispatchNotification({
      channel: 'discord',
      userId: recipient.userId,
      teamId: rule.teamId,
      type: 'monthly_digest',
      category: 'reports',
      presetIds: ['monthly-recap'],
      referenceType: 'digest',
      referenceId: digest.id,
      webhookUrl: channels.discordWebhookUrl,
      embeds: [{
        title: subject,
        description: `Indexed: ${digest.payload.totals.totalIndexed.toLocaleString('en-US')}/${digest.payload.totals.totalInspected.toLocaleString('en-US')} | Newly indexed: ${digest.payload.totals.newlyIndexedCount} | De-indexed: ${digest.payload.totals.deindexedCount}`,
        url: shareUrl,
        color: 0x059669,
        footer: { text: 'Request Indexing' },
      }],
      metadata: { digestId: digest.id, ruleId: rule.id, period },
    }, deps))
  }

  if (channels.slack && channels.slackWebhookUrl) {
    outcomes.push(await dispatchNotification({
      channel: 'slack',
      userId: recipient.userId,
      teamId: rule.teamId,
      type: 'monthly_digest',
      category: 'reports',
      presetIds: ['monthly-recap'],
      referenceType: 'digest',
      referenceId: digest.id,
      webhookUrl: channels.slackWebhookUrl,
      text: `*${subject}*\nIndexed: ${digest.payload.totals.totalIndexed.toLocaleString('en-US')}/${digest.payload.totals.totalInspected.toLocaleString('en-US')} | Newly indexed: ${digest.payload.totals.newlyIndexedCount} | De-indexed: ${digest.payload.totals.deindexedCount}\n<${shareUrl}|Open shareable summary>`,
      metadata: { digestId: digest.id, ruleId: rule.id, period },
    }, deps))
  }

  if (channels.webhook && channels.webhookUrl) {
    outcomes.push(await dispatchNotification({
      channel: 'webhook',
      userId: recipient.userId,
      teamId: rule.teamId,
      type: 'monthly_digest',
      category: 'reports',
      presetIds: ['monthly-recap'],
      referenceType: 'digest',
      referenceId: digest.id,
      url: channels.webhookUrl,
      secret: channels.webhookSecret,
      eventType: 'indexing.digest.monthly',
      payload: {
        event: 'indexing.digest.monthly',
        digestId: digest.id,
        publicId: digest.publicId,
        shareUrl,
        period,
        periodLabel,
        totals: digest.payload.totals,
        sites: digest.payload.sites,
      },
      metadata: { digestId: digest.id, ruleId: rule.id, period },
    }, deps))
  }

  const anyRetryableFailure = outcomes.some(o => o.status === 'failed' && !o.terminal)
  const anySent = outcomes.some(o => o.status === 'sent' || (o.status === 'skipped' && o.reason === 'idempotent-replay'))
  const anyFailed = outcomes.some(o => o.status === 'failed')
  const firstError = outcomes.find(o => o.status === 'failed')
  const nextMonthSendAt = nextMonthlyDigestSendAt(rule.params, now)

  if (anyRetryableFailure) {
    const reason = firstError?.status === 'failed' ? firstError.error : 'delivery-retry'
    const retryAt = new Date(now.getTime() + MONTHLY_DIGEST_RETRY_DELAY_MS)
    const nextSendAt = retryAt.getTime() < nextMonthSendAt.getTime() ? retryAt : nextMonthSendAt
    await deps.db.update(indexingDigests)
      .set({ deliveryStatus: 'failed', deliveryError: reason })
      .where(eq(indexingDigests.id, digest.id))
    await deps.db.update(indexingAlertRules)
      .set({ nextSendAt, lastFailedAt: now, lastFailureReason: reason, updatedAt: now })
      .where(eq(indexingAlertRules.id, rule.id))
    return { status: 'failed', digestId: digest.id }
  }

  if (anySent) {
    await deps.db.update(indexingDigests)
      .set({ deliveryStatus: 'sent', sentAt: now, deliveryError: null })
      .where(eq(indexingDigests.id, digest.id))
    await deps.db.update(indexingAlertRules)
      .set({ nextSendAt: nextMonthSendAt, lastSentAt: now, lastFailedAt: null, lastFailureReason: null, updatedAt: now })
      .where(eq(indexingAlertRules.id, rule.id))
    return { status: 'sent', digestId: digest.id }
  }

  if (anyFailed) {
    const reason = firstError?.status === 'failed' ? firstError.error : 'delivery-failed'
    await deps.db.update(indexingDigests)
      .set({ deliveryStatus: 'failed', deliveryError: reason })
      .where(eq(indexingDigests.id, digest.id))
    await deps.db.update(indexingAlertRules)
      .set({ nextSendAt: nextMonthSendAt, lastFailedAt: now, lastFailureReason: reason, updatedAt: now })
      .where(eq(indexingAlertRules.id, rule.id))
    return { status: 'failed', digestId: digest.id }
  }

  await deps.db.update(indexingDigests)
    .set({ deliveryStatus: 'skipped' })
    .where(eq(indexingDigests.id, digest.id))
  await deps.db.update(indexingAlertRules)
    .set({ nextSendAt: nextMonthSendAt, updatedAt: now })
    .where(eq(indexingAlertRules.id, rule.id))
  return { status: 'skipped', digestId: digest.id }
}
