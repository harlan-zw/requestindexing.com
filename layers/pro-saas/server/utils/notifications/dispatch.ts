import type { EmailOptoutCategory } from '../../../shared/email-categories'
import type { NotificationDeliveryChannel, NotificationDeliveryRow } from '../../database'
import type { BurstCapConfig } from './burst-cap'
import type { ChannelSendResult, DiscordChannelPayload, EmailChannelPayload, SlackChannelPayload, WebhookChannelPayload } from './channels'
import type { NotificationRolloutConfig } from './rollout'
import { and, eq, gte, isNull, lte, ne, or, sql } from 'drizzle-orm'
import { normalizeEmailAddress } from '../../../shared/email-categories'
import { notificationDeliveries } from '../../database'
import { isOptedOut } from '../email-optouts'
import { buildUnsubscribeUrl, listUnsubscribeHeaders } from '../unsubscribe-token'
import { buildBurstExemptRecipients, BURST_WINDOW_MS, isRecipientBurstCapped, normalizeBurstRecipient, resolveRecipientDailyCap } from './burst-cap'
import { isChannelError } from './channel-errors'
import { sendDiscordWebhookChannel, sendEmailChannel, sendGenericWebhookChannel, sendSlackWebhookChannel } from './channels'
import { evaluateNotificationRollout } from './rollout'

type Db = ReturnType<typeof useDrizzle>

const DEFAULT_LEASE_MS = 5 * 60_000
const keyEncoder = new TextEncoder()

function keyPart(value: string | number | null | undefined): string {
  const normalized = value == null ? '' : String(value)
  return `${keyEncoder.encode(normalized).byteLength}:${normalized}`
}

/** Stable logical delivery key, matching nuxtseo.com's `notification:v1` format. */
export function notificationDedupeKey(input: {
  userId: number
  type: string
  channel: NotificationDeliveryChannel
  referenceType?: string | null
  referenceId?: string | null
}): string {
  return `notification:v1|${[
    input.userId,
    input.type,
    input.channel,
    input.referenceType,
    input.referenceId,
  ].map(keyPart).join('|')}`
}

export type NotificationDispatchInput
  = | {
    channel: 'email'
    userId: number
    teamId?: number | null
    type: string
    category: EmailOptoutCategory
    presetIds?: readonly string[]
    referenceType?: string
    referenceId?: string
    to: string
    subject: string
    textBody: string
    htmlBody?: string
    metadata?: Record<string, unknown>
  }
  | {
    channel: 'discord'
    userId: number
    teamId?: number | null
    type: string
    category: EmailOptoutCategory
    presetIds?: readonly string[]
    referenceType?: string
    referenceId?: string
    webhookUrl: string
    content?: string
    embeds?: DiscordChannelPayload['embeds']
    metadata?: Record<string, unknown>
  }
  | {
    channel: 'slack'
    userId: number
    teamId?: number | null
    type: string
    category: EmailOptoutCategory
    presetIds?: readonly string[]
    referenceType?: string
    referenceId?: string
    webhookUrl: string
    text: string
    blocks?: SlackChannelPayload['blocks']
    metadata?: Record<string, unknown>
  }
  | {
    channel: 'webhook'
    userId: number
    teamId?: number | null
    type: string
    category: EmailOptoutCategory
    presetIds?: readonly string[]
    referenceType?: string
    referenceId?: string
    url: string
    secret?: string
    eventType?: string
    payload: Record<string, unknown>
    metadata?: Record<string, unknown>
  }

export interface NotificationDispatchAdapters {
  email?: (input: EmailChannelPayload) => Promise<ChannelSendResult>
  discord?: (input: DiscordChannelPayload) => Promise<ChannelSendResult>
  slack?: (input: SlackChannelPayload) => Promise<ChannelSendResult>
  webhook?: (input: WebhookChannelPayload) => Promise<ChannelSendResult>
}

export interface NotificationDispatchDeps {
  db: Db
  now?: Date
  rollout: NotificationRolloutConfig
  burstCap?: BurstCapConfig
  baseUrl?: string
  signingSecret?: string
  adapters?: NotificationDispatchAdapters
  maxAttempts?: number
  baseDelayMs?: number
  leaseMs?: number
  force?: boolean
}

export type NotificationDispatchOutcome
  = | { status: 'sent', id: string, externalId?: string, redirected: boolean }
    | { status: 'skipped', id: string, reason: 'optout' | 'idempotent-replay' | 'rollout' | 'burst-cap', detail?: string }
    | { status: 'failed', id: string, error: string, code?: string, terminal: boolean }
    | { status: 'in-flight', id: string }

function recipientKeyOf(input: NotificationDispatchInput): string {
  switch (input.channel) {
    case 'email': return normalizeEmailAddress(input.to)
    case 'discord': return normalizeBurstRecipient(input.webhookUrl)
    case 'slack': return normalizeBurstRecipient(input.webhookUrl)
    case 'webhook': return normalizeBurstRecipient(input.url)
  }
}

type ClaimResult
  = | { claimed: true, row: NotificationDeliveryRow, leaseToken: string }
    | { claimed: false, row: NotificationDeliveryRow, reason: 'sent' | 'leased' }

async function startOrClaimDelivery(
  db: Db,
  input: NotificationDispatchInput,
  opts: { now: Date, leaseMs: number, force?: boolean },
): Promise<ClaimResult> {
  const dedupeKey = notificationDedupeKey(input)
  const leaseToken = crypto.randomUUID()
  const leaseExpiresAt = new Date(opts.now.getTime() + opts.leaseMs)
  const recipientKey = recipientKeyOf(input)

  const [inserted] = await db.insert(notificationDeliveries)
    .values({
      dedupeKey,
      leaseToken,
      leaseExpiresAt,
      userId: input.userId,
      teamId: input.teamId ?? null,
      type: input.type,
      channel: input.channel,
      category: input.category,
      recipientKey,
      referenceType: input.referenceType ?? null,
      referenceId: input.referenceId ?? null,
      status: 'pending',
      metadata: input.metadata ?? null,
      createdAt: opts.now,
    })
    .onConflictDoNothing({ target: notificationDeliveries.dedupeKey })
    .returning()
  if (inserted)
    return { claimed: true, row: inserted, leaseToken }

  const conditions = [
    eq(notificationDeliveries.dedupeKey, dedupeKey),
    or(
      isNull(notificationDeliveries.leaseToken),
      isNull(notificationDeliveries.leaseExpiresAt),
      lte(notificationDeliveries.leaseExpiresAt, opts.now),
    ),
  ]
  if (!opts.force)
    conditions.push(ne(notificationDeliveries.status, 'sent'))

  const [reclaimed] = await db.update(notificationDeliveries)
    .set({
      status: 'pending',
      leaseToken,
      leaseExpiresAt,
      recipientKey,
      metadata: input.metadata ?? null,
    })
    .where(and(...conditions))
    .returning()
  if (reclaimed)
    return { claimed: true, row: reclaimed, leaseToken }

  const existing = await db.select()
    .from(notificationDeliveries)
    .where(eq(notificationDeliveries.dedupeKey, dedupeKey))
    .get()
  if (!existing)
    throw new Error(`Notification delivery row disappeared after conflict: ${dedupeKey}`)

  return {
    claimed: false,
    row: existing,
    reason: existing.status === 'sent' && !opts.force ? 'sent' : 'leased',
  }
}

async function markDeliverySkipped(db: Db, id: string, leaseToken: string, reason: string, now: Date): Promise<void> {
  await db.update(notificationDeliveries)
    .set({
      status: 'skipped',
      error: reason,
      lastAttemptAt: now,
      leaseToken: null,
      leaseExpiresAt: null,
    })
    .where(and(eq(notificationDeliveries.id, id), eq(notificationDeliveries.leaseToken, leaseToken)))
}

async function markDeliverySent(
  db: Db,
  id: string,
  leaseToken: string,
  opts: { externalId?: string, attempts: number, metadata: Record<string, unknown>, now: Date },
): Promise<void> {
  await db.update(notificationDeliveries)
    .set({
      status: 'sent',
      sentAt: opts.now,
      lastAttemptAt: opts.now,
      externalId: opts.externalId ?? null,
      error: null,
      lastErrorCode: null,
      attempts: opts.attempts,
      metadata: opts.metadata,
      leaseToken: null,
      leaseExpiresAt: null,
    })
    .where(and(eq(notificationDeliveries.id, id), eq(notificationDeliveries.leaseToken, leaseToken)))
}

async function markDeliveryFailed(
  db: Db,
  id: string,
  leaseToken: string,
  opts: { error: string, code?: string, attempts: number, now: Date },
): Promise<void> {
  await db.update(notificationDeliveries)
    .set({
      status: 'failed',
      error: opts.error,
      lastErrorCode: opts.code ?? null,
      attempts: opts.attempts,
      lastAttemptAt: opts.now,
      leaseToken: null,
      leaseExpiresAt: null,
    })
    .where(and(eq(notificationDeliveries.id, id), eq(notificationDeliveries.leaseToken, leaseToken)))
}

function sleep(ms: number): Promise<void> {
  return ms <= 0 ? Promise.resolve() : new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * Idempotent notification dispatcher with:
 * - D1 atomic send lease (prevents duplicate sends across retries/workers)
 * - `notification_optouts` enforcement + RFC 8058 `List-Unsubscribe` headers
 * - `off | shadow | live` rollout gate
 * - 24h per-recipient burst cap (email channel)
 * - Retry with exponential backoff for transient errors, immediate stop on terminal errors
 */
export async function dispatchNotification(
  input: NotificationDispatchInput,
  deps: NotificationDispatchDeps,
): Promise<NotificationDispatchOutcome> {
  const now = deps.now ?? new Date()
  const maxAttempts = deps.maxAttempts ?? 3
  const baseDelayMs = deps.baseDelayMs ?? 100
  const leaseMs = deps.leaseMs ?? DEFAULT_LEASE_MS

  const claim = await startOrClaimDelivery(deps.db, input, { now, leaseMs, force: deps.force })
  if (!claim.claimed) {
    if (claim.reason === 'sent')
      return { status: 'skipped', id: claim.row.id, reason: 'idempotent-replay' }
    return { status: 'in-flight', id: claim.row.id }
  }

  const { row, leaseToken } = claim

  // 1. Honor email opt-outs from `notification_optouts`.
  if (input.channel === 'email') {
    const optedOut = await isOptedOut(deps.db, input.to, input.category)
    if (optedOut) {
      await markDeliverySkipped(deps.db, row.id, leaseToken, 'optout', now)
      return { status: 'skipped', id: row.id, reason: 'optout' }
    }
  }

  // 2. Rollout gate (`off | shadow | live`).
  const decision = evaluateNotificationRollout({
    type: input.type,
    channel: input.channel,
    recipient: input.channel === 'email' ? input.to : undefined,
    presetIds: input.presetIds,
    config: deps.rollout,
  })
  if (decision.action === 'hold') {
    await markDeliverySkipped(deps.db, row.id, leaseToken, decision.reason, now)
    return { status: 'skipped', id: row.id, reason: 'rollout', detail: decision.reason }
  }

  // 3. Per-recipient 24h burst cap on email (counts intended recipient so shadow tests the cap).
  if (input.channel === 'email') {
    const cap = resolveRecipientDailyCap(deps.burstCap?.dailyCap)
    const exempt = buildBurstExemptRecipients({
      shadowTo: deps.burstCap?.shadowTo ?? deps.rollout.shadowTo,
      liveTo: deps.burstCap?.liveTo ?? deps.rollout.liveTo,
    })
    const cutoff = new Date(now.getTime() - BURST_WINDOW_MS)
    const capped = await isRecipientBurstCapped({
      recipientKey: input.to,
      cap,
      exemptRecipients: exempt,
      countSentLast24h: async (recipientKey) => {
        const countRow = await deps.db.select({ n: sql<number>`count(*)` })
          .from(notificationDeliveries)
          .where(and(
            eq(notificationDeliveries.recipientKey, recipientKey),
            eq(notificationDeliveries.channel, 'email'),
            eq(notificationDeliveries.status, 'sent'),
            gte(notificationDeliveries.createdAt, cutoff),
          ))
          .get()
        return Number(countRow?.n ?? 0)
      },
    })
    if (capped) {
      await markDeliverySkipped(deps.db, row.id, leaseToken, 'recipient-burst-cap', now)
      return { status: 'skipped', id: row.id, reason: 'burst-cap', detail: 'recipient-burst-cap' }
    }
  }

  // 4. Build RFC 8058 one-click unsubscribe headers for live email sends.
  let emailHeaders: Record<string, string> | undefined
  let redirectedTo: string | undefined
  if (input.channel === 'email') {
    if (decision.action === 'shadow') {
      redirectedTo = decision.redirectTo
    }
    else if (deps.signingSecret && deps.baseUrl) {
      const unsubscribeUrl = await buildUnsubscribeUrl(
        { email: input.to, category: input.category },
        { secret: deps.signingSecret, now, baseUrl: deps.baseUrl },
      )
      emailHeaders = listUnsubscribeHeaders(unsubscribeUrl)
    }
  }

  // 5. Execute channel send with retries for transient failures.
  const adapters = deps.adapters ?? {}
  let lastError: unknown
  let sendResult: ChannelSendResult | undefined
  let attempts = 0

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    attempts = attempt
    try {
      switch (input.channel) {
        case 'email': {
          const payload: EmailChannelPayload = {
            to: redirectedTo ?? input.to,
            subject: redirectedTo ? `[→${input.to}] ${input.subject}` : input.subject,
            textBody: input.textBody,
            htmlBody: input.htmlBody,
            headers: emailHeaders,
          }
          sendResult = await (adapters.email ?? sendEmailChannel)(payload)
          break
        }
        case 'discord': {
          const payload: DiscordChannelPayload = {
            webhookUrl: input.webhookUrl,
            content: input.content,
            embeds: input.embeds,
          }
          sendResult = await (adapters.discord ?? sendDiscordWebhookChannel)(payload)
          break
        }
        case 'slack': {
          const payload: SlackChannelPayload = {
            webhookUrl: input.webhookUrl,
            text: input.text,
            blocks: input.blocks,
          }
          sendResult = await (adapters.slack ?? sendSlackWebhookChannel)(payload)
          break
        }
        case 'webhook': {
          const payload: WebhookChannelPayload = {
            url: input.url,
            secret: input.secret,
            eventType: input.eventType,
            deliveryId: row.id,
            payload: input.payload,
          }
          sendResult = await (adapters.webhook ?? sendGenericWebhookChannel)(payload)
          break
        }
      }
      break
    }
    catch (err) {
      lastError = err
      if (isChannelError(err) && err.kind === 'terminal')
        break
      if (attempt < maxAttempts)
        await sleep(baseDelayMs * 2 ** (attempt - 1))
    }
  }

  if (sendResult) {
    await markDeliverySent(deps.db, row.id, leaseToken, {
      externalId: sendResult.externalId,
      attempts,
      now,
      metadata: {
        ...(input.metadata ?? {}),
        ...(sendResult.metadata ?? {}),
        intendedRecipient: recipientKeyOf(input),
        ...(redirectedTo ? { redirectedTo } : {}),
      },
    })
    return {
      status: 'sent',
      id: row.id,
      externalId: sendResult.externalId,
      redirected: Boolean(redirectedTo),
    }
  }

  const errorMessage = lastError instanceof Error ? lastError.message : String(lastError)
  const channelError = isChannelError(lastError) ? lastError : undefined
  await markDeliveryFailed(deps.db, row.id, leaseToken, {
    error: errorMessage,
    code: channelError?.code,
    attempts,
    now,
  })
  return {
    status: 'failed',
    id: row.id,
    error: errorMessage,
    code: channelError?.code,
    terminal: channelError?.kind === 'terminal',
  }
}
