import type { AlertIncidentState } from '#layers/pro-saas/server/database'
import type { AlertDeliveryOutboxPayload } from '../../shared/alert-triggers'
import { and, eq, exists, inArray, isNull, lte, or } from 'drizzle-orm'
import { alertIncidents, indexingAlertRules } from '#layers/pro-saas/server/database'

type Db = ReturnType<typeof useDrizzle>

const DEFAULT_CLAIM_LEASE_MS = 15 * 60_000
const RESOLVABLE_INCIDENT_STATES: AlertIncidentState[] = ['claimed', 'queued', 'sent', 'skipped', 'failed', 'undeliverable']

export interface AlertIncidentClaim {
  alertId: string
  eventKey: string
  episodeId: string
  claimToken: string
}

/**
 * Atomically claim one open alert incident episode.
 * - An already-active or already-sent open incident returns `null` (deduped).
 * - A failed incident or expired claim reclaims the SAME `episodeId` so
 *   downstream provider idempotency remains stable.
 * - A resolved incident reopens with a NEW `episodeId`.
 */
export async function claimAlertIncident(
  db: Db,
  input: {
    alertId: string
    eventKey: string
    siteId: string | null
    deliveryIntent?: AlertDeliveryOutboxPayload
  },
  opts: { now?: Date, leaseMs?: number, episodeId?: string } = {},
): Promise<AlertIncidentClaim | null> {
  const now = opts.now ?? new Date()
  const claimToken = crypto.randomUUID()
  const episodeId = opts.episodeId ?? crypto.randomUUID()
  const claimExpiresAt = new Date(now.getTime() + (opts.leaseMs ?? DEFAULT_CLAIM_LEASE_MS))

  const values = {
    alertId: input.alertId,
    eventKey: input.eventKey,
    episodeId,
    siteId: input.siteId,
    state: 'claimed' as const,
    claimToken,
    claimExpiresAt,
    deliveryToken: null,
    deliveryIntent: input.deliveryIntent ?? null,
    openedAt: now,
    lastObservedAt: now,
    resolvedAt: null,
    updatedAt: now,
  }

  const [inserted] = await db.insert(alertIncidents)
    .values(values)
    .onConflictDoNothing({ target: [alertIncidents.alertId, alertIncidents.eventKey] })
    .returning({ alertId: alertIncidents.alertId })
  if (inserted)
    return { alertId: input.alertId, eventKey: input.eventKey, episodeId, claimToken }

  // Failed delivery or expired ownership retries the same episode.
  const [reclaimed] = await db.update(alertIncidents)
    .set({
      state: 'claimed',
      claimToken,
      claimExpiresAt,
      deliveryToken: null,
      deliveryIntent: input.deliveryIntent ?? null,
      lastObservedAt: now,
      updatedAt: now,
    })
    .where(and(
      eq(alertIncidents.alertId, input.alertId),
      eq(alertIncidents.eventKey, input.eventKey),
      or(
        eq(alertIncidents.state, 'failed'),
        and(
          inArray(alertIncidents.state, ['claimed', 'delivering']),
          or(isNull(alertIncidents.claimExpiresAt), lte(alertIncidents.claimExpiresAt, now)),
        ),
      ),
    ))
    .returning({ episodeId: alertIncidents.episodeId })
  if (reclaimed)
    return { alertId: input.alertId, eventKey: input.eventKey, episodeId: reclaimed.episodeId, claimToken }

  // Recovery is the only transition that mints a fresh episode identity.
  const [reopened] = await db.update(alertIncidents)
    .set(values)
    .where(and(
      eq(alertIncidents.alertId, input.alertId),
      eq(alertIncidents.eventKey, input.eventKey),
      eq(alertIncidents.state, 'resolved'),
    ))
    .returning({ episodeId: alertIncidents.episodeId })

  return reopened
    ? { alertId: input.alertId, eventKey: input.eventKey, episodeId: reopened.episodeId, claimToken }
    : null
}

export type AlertIncidentDeliveryClaim
  = | { _tag: 'claimed', alertId: string, eventKey: string, episodeId: string, claimToken: string, deliveryToken: string }
    | { _tag: 'active' }
    | { _tag: 'stale', reason: 'disabled' | 'episode' | 'state' }

export async function claimAlertIncidentForDelivery(
  db: Db,
  input: AlertIncidentClaim,
  opts: { now?: Date, leaseMs?: number } = {},
): Promise<AlertIncidentDeliveryClaim> {
  const now = opts.now ?? new Date()
  const deliveryToken = crypto.randomUUID()
  const claimExpiresAt = new Date(now.getTime() + (opts.leaseMs ?? DEFAULT_CLAIM_LEASE_MS))

  const enabledRule = db.select({ id: indexingAlertRules.id })
    .from(indexingAlertRules)
    .where(and(
      eq(indexingAlertRules.id, alertIncidents.alertId),
      eq(indexingAlertRules.disabled, false),
    ))

  const [claimed] = await db.update(alertIncidents)
    .set({ state: 'delivering', deliveryToken, claimExpiresAt, updatedAt: now })
    .where(and(
      eq(alertIncidents.alertId, input.alertId),
      eq(alertIncidents.eventKey, input.eventKey),
      eq(alertIncidents.episodeId, input.episodeId),
      eq(alertIncidents.claimToken, input.claimToken),
      exists(enabledRule),
      or(
        inArray(alertIncidents.state, ['claimed', 'queued', 'failed']),
        and(
          eq(alertIncidents.state, 'delivering'),
          or(isNull(alertIncidents.claimExpiresAt), lte(alertIncidents.claimExpiresAt, now)),
        ),
      ),
    ))
    .returning({ episodeId: alertIncidents.episodeId })

  if (claimed)
    return { _tag: 'claimed', ...input, deliveryToken }

  const [incident, rule] = await Promise.all([
    db.select({
      episodeId: alertIncidents.episodeId,
      state: alertIncidents.state,
      claimExpiresAt: alertIncidents.claimExpiresAt,
    })
      .from(alertIncidents)
      .where(and(eq(alertIncidents.alertId, input.alertId), eq(alertIncidents.eventKey, input.eventKey)))
      .get(),
    db.select({ disabled: indexingAlertRules.disabled })
      .from(indexingAlertRules)
      .where(eq(indexingAlertRules.id, input.alertId))
      .get(),
  ])

  if (!rule || rule.disabled)
    return { _tag: 'stale', reason: 'disabled' }
  if (!incident || incident.episodeId !== input.episodeId)
    return { _tag: 'stale', reason: 'episode' }
  if (incident.state === 'delivering' && incident.claimExpiresAt && incident.claimExpiresAt > now)
    return { _tag: 'active' }
  return { _tag: 'stale', reason: 'state' }
}

export async function finishAlertIncidentDelivery(
  db: Db,
  claim: Extract<AlertIncidentDeliveryClaim, { _tag: 'claimed' }>,
  outcome: 'queued' | 'sent' | 'skipped' | 'failed' | 'undeliverable',
  opts: { now?: Date } = {},
): Promise<boolean> {
  const now = opts.now ?? new Date()
  const [finished] = await db.update(alertIncidents)
    .set({ state: outcome, deliveryToken: null, claimExpiresAt: null, updatedAt: now })
    .where(and(
      eq(alertIncidents.alertId, claim.alertId),
      eq(alertIncidents.eventKey, claim.eventKey),
      eq(alertIncidents.episodeId, claim.episodeId),
      eq(alertIncidents.claimToken, claim.claimToken),
      eq(alertIncidents.deliveryToken, claim.deliveryToken),
      eq(alertIncidents.state, 'delivering'),
    ))
    .returning({ episodeId: alertIncidents.episodeId })
  return Boolean(finished)
}

/** Resolve every open incident for this rule and Site after hysteresis recovery. */
export async function resolveAlertIncidents(
  db: Db,
  input: { alertId: string, siteId: string },
  opts: { now?: Date } = {},
): Promise<number> {
  const now = opts.now ?? new Date()
  const resolved = await db.update(alertIncidents)
    .set({
      state: 'resolved',
      claimToken: null,
      claimExpiresAt: null,
      deliveryToken: null,
      resolvedAt: now,
      updatedAt: now,
    })
    .where(and(
      eq(alertIncidents.alertId, input.alertId),
      eq(alertIncidents.siteId, input.siteId),
      inArray(alertIncidents.state, RESOLVABLE_INCIDENT_STATES),
    ))
    .returning({ eventKey: alertIncidents.eventKey })
  return resolved.length
}
