import type { AlertDeliveryOutboxRow } from '#layers/pro-saas/server/database'
import type { AlertDeliveryOutboxPayload, AlertNoticeEvidenceItem, IndexingAlertPresetId } from '../../shared/alert-triggers'
import type { AlertIncidentClaim } from './alert-incident-claims'
import { and, asc, eq, exists, gte, inArray, isNotNull, isNull, lte, notExists, or, sql } from 'drizzle-orm'
import { alertDeliveryOutbox, alertIncidents, indexingAlertRules, sites } from '#layers/pro-saas/server/database'
import { hasRealtimeChannel, normalizeAlertRuleChannels } from '../../shared/alert-triggers'

type Db = ReturnType<typeof useDrizzle>

const OUTBOX_LEASE_MS = 5 * 60_000
const D1_IN_CHUNK_SIZE = 40
const D1_PAIR_CHUNK_SIZE = 25

function chunkItems<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let i = 0; i < items.length; i += size)
    chunks.push(items.slice(i, i + size))
  return chunks
}

/**
 * Max 1 combined alert email per Team per 24h (ported from nuxtseo.com).
 * Fresh email firings wait until the Team's next send window and coalesce into
 * one roll-up email, while Slack/Discord/Webhook channels still dispatch
 * immediately.
 */
export const TEAM_ALERT_EMAIL_INTERVAL_MS = 24 * 60 * 60 * 1000

export function alertDeliveryIdentity(input: { alertId: string, episodeId: string }): string {
  return `alert:${input.alertId}:${input.episodeId}`
}

/** Order-independent deterministic combined email key over member delivery keys. */
export async function combinedAlertDeliveryIdentity(deliveryKeys: string[]): Promise<string> {
  const sorted = [...deliveryKeys].sort().join('|')
  const hashBuffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sorted))
  const hex = Array.from(new Uint8Array(hashBuffer), byte => byte.toString(16).padStart(2, '0')).join('').slice(0, 24)
  return `combined:${hex}`
}

export interface StageAlertDeliveryInput {
  deliveryPhase: 'off' | 'shadow' | 'live'
  presetId: IndexingAlertPresetId
  sourceEventKey: string
  claim: AlertIncidentClaim
  teamId: number
  siteId: string
  label: string
  reason: string
  finding?: string
  evidence?: AlertNoticeEvidenceItem[]
  evidenceTotal?: number
  siteUrl?: string
  link: string
  emailEventKey?: string
}

/** Persist delivery intent durably before dispatch. */
export async function stageAlertDelivery(
  db: Db,
  input: StageAlertDeliveryInput,
  opts: { now?: Date } = {},
): Promise<AlertDeliveryOutboxRow> {
  const now = opts.now ?? new Date()
  const deliveryKey = alertDeliveryIdentity({ alertId: input.claim.alertId, episodeId: input.claim.episodeId })
  const payload: AlertDeliveryOutboxPayload = {
    deliveryPhase: input.deliveryPhase,
    presetId: input.presetId,
    sourceEventKey: input.sourceEventKey,
    label: input.label,
    reason: input.reason,
    finding: input.finding,
    evidence: input.evidence,
    evidenceTotal: input.evidenceTotal,
    siteUrl: input.siteUrl,
    link: input.link,
  }

  const [inserted] = await db.insert(alertDeliveryOutbox)
    .values({
      alertId: input.claim.alertId,
      episodeId: input.claim.episodeId,
      eventKey: input.claim.eventKey,
      emailEventKey: input.emailEventKey ?? deliveryKey,
      incidentClaimToken: input.claim.claimToken,
      teamId: input.teamId,
      siteId: input.siteId,
      payload,
      state: 'pending',
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing({ target: [alertDeliveryOutbox.alertId, alertDeliveryOutbox.episodeId] })
    .returning()
  if (inserted) {
    await db.update(alertIncidents)
      .set({ state: 'queued', claimExpiresAt: null, updatedAt: now })
      .where(and(
        eq(alertIncidents.alertId, input.claim.alertId),
        eq(alertIncidents.eventKey, input.claim.eventKey),
        eq(alertIncidents.episodeId, input.claim.episodeId),
        eq(alertIncidents.claimToken, input.claim.claimToken),
        eq(alertIncidents.state, 'claimed'),
      ))
    return inserted
  }

  // Re-attach a fresh incident claim to an already-pending (or expired dispatching)
  // retry row while preserving any completed real-time leg.
  const [reattached] = await db.update(alertDeliveryOutbox)
    .set({
      incidentClaimToken: input.claim.claimToken,
      payload,
      state: 'pending',
      dispatchToken: null,
      dispatchExpiresAt: null,
      lastError: null,
      updatedAt: now,
    })
    .where(and(
      eq(alertDeliveryOutbox.alertId, input.claim.alertId),
      eq(alertDeliveryOutbox.episodeId, input.claim.episodeId),
      or(
        eq(alertDeliveryOutbox.state, 'pending'),
        and(
          eq(alertDeliveryOutbox.state, 'dispatching'),
          or(isNull(alertDeliveryOutbox.dispatchExpiresAt), lte(alertDeliveryOutbox.dispatchExpiresAt, now)),
        ),
      ),
    ))
    .returning()
  if (reattached) {
    await db.update(alertIncidents)
      .set({ state: 'queued', claimExpiresAt: null, updatedAt: now })
      .where(and(
        eq(alertIncidents.alertId, input.claim.alertId),
        eq(alertIncidents.eventKey, input.claim.eventKey),
        eq(alertIncidents.episodeId, input.claim.episodeId),
        eq(alertIncidents.claimToken, input.claim.claimToken),
        eq(alertIncidents.state, 'claimed'),
      ))
    return reattached
  }

  // Re-stage a previously dispatched/cancelled row under a fresh incident claim.
  const [restaged] = await db.update(alertDeliveryOutbox)
    .set({
      incidentClaimToken: input.claim.claimToken,
      payload,
      state: 'pending',
      dispatchToken: null,
      dispatchExpiresAt: null,
      realtimeDispatchedAt: null,
      emailSentAt: null,
      lastError: null,
      updatedAt: now,
    })
    .where(and(
      eq(alertDeliveryOutbox.alertId, input.claim.alertId),
      eq(alertDeliveryOutbox.episodeId, input.claim.episodeId),
      inArray(alertDeliveryOutbox.state, ['dispatched', 'cancelled']),
    ))
    .returning()
  if (restaged) {
    await db.update(alertIncidents)
      .set({ state: 'queued', claimExpiresAt: null, updatedAt: now })
      .where(and(
        eq(alertIncidents.alertId, input.claim.alertId),
        eq(alertIncidents.eventKey, input.claim.eventKey),
        eq(alertIncidents.episodeId, input.claim.episodeId),
        eq(alertIncidents.claimToken, input.claim.claimToken),
        eq(alertIncidents.state, 'claimed'),
      ))
    return restaged
  }

  const existing = await db.select()
    .from(alertDeliveryOutbox)
    .where(and(
      eq(alertDeliveryOutbox.alertId, input.claim.alertId),
      eq(alertDeliveryOutbox.episodeId, input.claim.episodeId),
    ))
    .get()
  if (!existing)
    throw new Error(`Alert outbox row disappeared after conflict: ${input.claim.alertId}/${input.claim.episodeId}`)
  return existing
}

/** Atomically pin several pending rows to one combined email identity before dispatch. */
export async function combineAlertOutboxEmailIdentity(
  db: Db,
  rows: Array<{ alertId: string, episodeId: string }>,
  opts: { now?: Date } = {},
): Promise<string | null> {
  if (rows.length < 2)
    return null
  const emailEventKey = await combinedAlertDeliveryIdentity(rows.map(alertDeliveryIdentity))
  const now = opts.now ?? new Date()
  let updatedCount = 0
  for (const chunk of chunkItems(rows, D1_PAIR_CHUNK_SIZE)) {
    const predicates = chunk.map(row => and(
      eq(alertDeliveryOutbox.alertId, row.alertId),
      eq(alertDeliveryOutbox.episodeId, row.episodeId),
      eq(alertDeliveryOutbox.state, 'pending'),
    ))
    const updated = await db.update(alertDeliveryOutbox)
      .set({ emailEventKey, updatedAt: now })
      .where(or(...predicates))
      .returning({ alertId: alertDeliveryOutbox.alertId })
    updatedCount += updated.length
  }
  if (updatedCount !== rows.length)
    throw new Error(`Could not combine ${rows.length} alert outbox rows before dispatch`)
  return emailEventKey
}

/** Drop pending/dispatching rows whose rule was disabled, incident resolved, or Site deleted. */
export async function cancelStaleAlertOutboxRows(db: Db, opts: { now?: Date } = {}): Promise<number> {
  const now = opts.now ?? new Date()
  const liveRule = db.select({ id: indexingAlertRules.id })
    .from(indexingAlertRules)
    .where(and(
      eq(indexingAlertRules.id, alertDeliveryOutbox.alertId),
      eq(indexingAlertRules.disabled, false),
    ))
  const liveIncident = db.select({ episodeId: alertIncidents.episodeId })
    .from(alertIncidents)
    .where(and(
      eq(alertIncidents.alertId, alertDeliveryOutbox.alertId),
      eq(alertIncidents.episodeId, alertDeliveryOutbox.episodeId),
      eq(alertIncidents.claimToken, alertDeliveryOutbox.incidentClaimToken),
      inArray(alertIncidents.state, ['claimed', 'queued', 'delivering', 'failed']),
    ))
  const liveSite = db.select({ id: sites.id })
    .from(sites)
    .where(and(
      eq(sites.id, alertDeliveryOutbox.siteId),
      eq(sites.active, true),
    ))

  const cancelled = await db.update(alertDeliveryOutbox)
    .set({ state: 'cancelled', dispatchToken: null, dispatchExpiresAt: null, updatedAt: now })
    .where(and(
      inArray(alertDeliveryOutbox.state, ['pending', 'dispatching']),
      or(notExists(liveRule), notExists(liveIncident), and(isNotNull(alertDeliveryOutbox.siteId), notExists(liveSite))),
    ))
    .returning({ alertId: alertDeliveryOutbox.alertId })
  return cancelled.length
}

/**
 * Teams that actually sent an alert EMAIL inside the 24h cooldown window.
 * Keyed on `emailSentAt` so real-time-only alerts, shadow/off skips, and
 * dual-channel rows whose real-time leg fired during cooldown never extend or
 * trigger the email cooldown.
 */
export async function teamsInAlertEmailCooldown(
  db: Db,
  teamIds: number[],
  opts: { now?: Date, intervalMs?: number } = {},
): Promise<Set<number>> {
  const uniqueTeamIds = [...new Set(teamIds)]
  if (!uniqueTeamIds.length)
    return new Set()
  const now = opts.now ?? new Date()
  const since = new Date(now.getTime() - (opts.intervalMs ?? TEAM_ALERT_EMAIL_INTERVAL_MS))
  const cooling = new Set<number>()

  for (const chunk of chunkItems(uniqueTeamIds, D1_IN_CHUNK_SIZE)) {
    const rows = await db.select({ teamId: alertDeliveryOutbox.teamId })
      .from(alertDeliveryOutbox)
      .where(and(
        inArray(alertDeliveryOutbox.teamId, chunk),
        isNotNull(alertDeliveryOutbox.emailSentAt),
        gte(alertDeliveryOutbox.emailSentAt, since),
      ))
      .all()

    for (const row of rows)
      cooling.add(row.teamId)
  }
  return cooling
}

/** Alert rules wired to at least one real-time destination (Discord, Slack, or webhook). */
export async function alertsWithRealtimeChannels(db: Db, alertIds: string[]): Promise<Set<string>> {
  const uniqueIds = [...new Set(alertIds)]
  if (!uniqueIds.length)
    return new Set()
  const realtime = new Set<string>()
  for (const chunk of chunkItems(uniqueIds, D1_IN_CHUNK_SIZE)) {
    const rows = await db.select({
      id: indexingAlertRules.id,
      channels: indexingAlertRules.channels,
    })
      .from(indexingAlertRules)
      .where(inArray(indexingAlertRules.id, chunk))
      .all()

    for (const row of rows) {
      if (hasRealtimeChannel(normalizeAlertRuleChannels(row.channels)))
        realtime.add(row.id)
    }
  }
  return realtime
}

export async function loadDispatchableAlertOutboxRows(
  db: Db,
  opts: { now?: Date, limit?: number } = {},
): Promise<AlertDeliveryOutboxRow[]> {
  const now = opts.now ?? new Date()
  return db.select()
    .from(alertDeliveryOutbox)
    .where(or(
      eq(alertDeliveryOutbox.state, 'pending'),
      and(
        eq(alertDeliveryOutbox.state, 'dispatching'),
        or(isNull(alertDeliveryOutbox.dispatchExpiresAt), lte(alertDeliveryOutbox.dispatchExpiresAt, now)),
      ),
    ))
    .orderBy(asc(alertDeliveryOutbox.createdAt))
    .limit(opts.limit ?? 100)
    .all()
}

export interface AlertOutboxClaim {
  row: AlertDeliveryOutboxRow
  dispatchToken: string
}

export async function claimAlertOutbox(
  db: Db,
  input: { alertId: string, episodeId: string },
  opts: { now?: Date, leaseMs?: number } = {},
): Promise<AlertOutboxClaim | null> {
  const now = opts.now ?? new Date()
  const dispatchToken = crypto.randomUUID()
  const dispatchExpiresAt = new Date(now.getTime() + (opts.leaseMs ?? OUTBOX_LEASE_MS))

  const liveRule = db.select({ id: indexingAlertRules.id })
    .from(indexingAlertRules)
    .where(and(
      eq(indexingAlertRules.id, alertDeliveryOutbox.alertId),
      eq(indexingAlertRules.disabled, false),
    ))

  const liveIncident = db.select({ episodeId: alertIncidents.episodeId })
    .from(alertIncidents)
    .where(and(
      eq(alertIncidents.alertId, alertDeliveryOutbox.alertId),
      eq(alertIncidents.episodeId, alertDeliveryOutbox.episodeId),
      eq(alertIncidents.claimToken, alertDeliveryOutbox.incidentClaimToken),
      or(
        inArray(alertIncidents.state, ['claimed', 'queued', 'failed']),
        and(
          eq(alertIncidents.state, 'delivering'),
          or(isNull(alertIncidents.claimExpiresAt), lte(alertIncidents.claimExpiresAt, now)),
        ),
      ),
    ))

  const [row] = await db.update(alertDeliveryOutbox)
    .set({
      state: 'dispatching',
      dispatchToken,
      dispatchExpiresAt,
      attempts: sql`${alertDeliveryOutbox.attempts} + 1`,
      updatedAt: now,
    })
    .where(and(
      eq(alertDeliveryOutbox.alertId, input.alertId),
      eq(alertDeliveryOutbox.episodeId, input.episodeId),
      exists(liveRule),
      exists(liveIncident),
      or(
        eq(alertDeliveryOutbox.state, 'pending'),
        and(
          eq(alertDeliveryOutbox.state, 'dispatching'),
          or(isNull(alertDeliveryOutbox.dispatchExpiresAt), lte(alertDeliveryOutbox.dispatchExpiresAt, now)),
        ),
      ),
    ))
    .returning()

  return row ? { row, dispatchToken } : null
}

export async function markAlertOutboxDispatched(
  db: Db,
  claim: AlertOutboxClaim,
  opts: { now?: Date, emailSent?: boolean, realtimeDispatched?: boolean } = {},
): Promise<void> {
  const now = opts.now ?? new Date()
  await db.update(alertDeliveryOutbox)
    .set({
      state: 'dispatched',
      dispatchToken: null,
      dispatchExpiresAt: null,
      lastError: null,
      queuedAt: now,
      ...(opts.emailSent ? { emailSentAt: now } : {}),
      ...(opts.realtimeDispatched ? { realtimeDispatchedAt: now } : {}),
      updatedAt: now,
    })
    .where(and(
      eq(alertDeliveryOutbox.alertId, claim.row.alertId),
      eq(alertDeliveryOutbox.episodeId, claim.row.episodeId),
      eq(alertDeliveryOutbox.dispatchToken, claim.dispatchToken),
      eq(alertDeliveryOutbox.state, 'dispatching'),
    ))
}

/**
 * Record that real-time channels (Discord/Slack/Webhook) already dispatched for
 * a dual-channel row while keeping the row `pending` so its email leg leaves
 * once the Team's 24h email cooldown expires.
 */
export async function markAlertOutboxRealtimeSentPendingEmail(
  db: Db,
  claim: AlertOutboxClaim,
  opts: { now?: Date } = {},
): Promise<void> {
  const now = opts.now ?? new Date()
  await db.update(alertDeliveryOutbox)
    .set({
      state: 'pending',
      dispatchToken: null,
      dispatchExpiresAt: null,
      realtimeDispatchedAt: now,
      lastError: null,
      updatedAt: now,
    })
    .where(and(
      eq(alertDeliveryOutbox.alertId, claim.row.alertId),
      eq(alertDeliveryOutbox.episodeId, claim.row.episodeId),
      eq(alertDeliveryOutbox.dispatchToken, claim.dispatchToken),
      eq(alertDeliveryOutbox.state, 'dispatching'),
    ))
}

export async function releaseAlertOutboxToPending(
  db: Db,
  claim: AlertOutboxClaim,
  error: string,
  opts: { now?: Date } = {},
): Promise<void> {
  const now = opts.now ?? new Date()
  await db.update(alertDeliveryOutbox)
    .set({
      state: 'pending',
      dispatchToken: null,
      dispatchExpiresAt: null,
      lastError: error.slice(0, 500),
      updatedAt: now,
    })
    .where(and(
      eq(alertDeliveryOutbox.alertId, claim.row.alertId),
      eq(alertDeliveryOutbox.episodeId, claim.row.episodeId),
      eq(alertDeliveryOutbox.dispatchToken, claim.dispatchToken),
      eq(alertDeliveryOutbox.state, 'dispatching'),
    ))
}
