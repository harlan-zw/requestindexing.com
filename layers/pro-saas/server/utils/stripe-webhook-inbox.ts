// Idempotent Stripe webhook inbox ported from nuxtseo.com.
// Uses atomic D1 lease claims (`start` -> `complete` / `fail`) with stale
// lease takeover so replays dedupe, concurrent deliveries return `busy`, and
// failed or crashed deliveries recover safely.
import { and, eq, isNull, lt, or, sql } from 'drizzle-orm'
import { stripeWebhookEvents } from '#schema/pro'

export type StripeWebhookInboxStatus = 'processing' | 'completed' | 'failed'

export interface StripeWebhookInboxRow {
  eventId: string
  eventType: string
  status: StripeWebhookInboxStatus
  processingStartedAt: Date | null
}

interface StartProcessingInput {
  eventId: string
  eventType: string
  leaseId: string
  now: Date
}

interface RetryProcessingInput extends StartProcessingInput {
  staleBefore: Date
}

interface FinishProcessingInput {
  eventId: string
  leaseId: string
  now: Date
}

interface FailProcessingInput extends FinishProcessingInput {
  error: string
}

export interface StripeWebhookInboxStore {
  start: (input: StartProcessingInput) => Promise<boolean>
  read: (eventId: string) => Promise<StripeWebhookInboxRow | null>
  retry: (input: RetryProcessingInput) => Promise<boolean>
  complete: (input: FinishProcessingInput) => Promise<boolean>
  fail: (input: FailProcessingInput) => Promise<boolean>
}

export type StripeWebhookInboxResult<T>
  = | { outcome: 'processed', value: T }
    | { outcome: 'deduped' }
    | { outcome: 'busy' }

const DEFAULT_LEASE_MS = 10 * 60 * 1000
const MAX_ERROR_LENGTH = 2000

export function createStripeWebhookInboxStore(db: ReturnType<typeof useDrizzle>): StripeWebhookInboxStore {
  return {
    async start(input) {
      const inserted = await db.insert(stripeWebhookEvents).values({
        eventId: input.eventId,
        eventType: input.eventType,
        status: 'processing',
        attempts: 1,
        processingStartedAt: input.now,
        leaseId: input.leaseId,
        processedAt: input.now,
        lastError: null,
      }).onConflictDoNothing().returning({ eventId: stripeWebhookEvents.eventId })
      return inserted.length > 0
    },

    async read(eventId) {
      return await db.select({
        eventId: stripeWebhookEvents.eventId,
        eventType: stripeWebhookEvents.eventType,
        status: stripeWebhookEvents.status,
        processingStartedAt: stripeWebhookEvents.processingStartedAt,
      })
        .from(stripeWebhookEvents)
        .where(eq(stripeWebhookEvents.eventId, eventId))
        .get() ?? null
    },

    async retry(input) {
      const claimed = await db.update(stripeWebhookEvents)
        .set({
          status: 'processing',
          attempts: sql<number>`${stripeWebhookEvents.attempts} + 1`,
          processingStartedAt: input.now,
          leaseId: input.leaseId,
          lastError: null,
        })
        .where(and(
          eq(stripeWebhookEvents.eventId, input.eventId),
          eq(stripeWebhookEvents.eventType, input.eventType),
          or(
            eq(stripeWebhookEvents.status, 'failed'),
            and(
              eq(stripeWebhookEvents.status, 'processing'),
              or(
                isNull(stripeWebhookEvents.processingStartedAt),
                lt(stripeWebhookEvents.processingStartedAt, input.staleBefore),
              ),
            ),
          ),
        ))
        .returning({ eventId: stripeWebhookEvents.eventId })
      return claimed.length > 0
    },

    async complete(input) {
      const completed = await db.update(stripeWebhookEvents)
        .set({
          status: 'completed',
          processingStartedAt: null,
          leaseId: null,
          processedAt: input.now,
          lastError: null,
        })
        .where(and(
          eq(stripeWebhookEvents.eventId, input.eventId),
          eq(stripeWebhookEvents.status, 'processing'),
          eq(stripeWebhookEvents.leaseId, input.leaseId),
        ))
        .returning({ eventId: stripeWebhookEvents.eventId })
      return completed.length > 0
    },

    async fail(input) {
      const failed = await db.update(stripeWebhookEvents)
        .set({
          status: 'failed',
          processingStartedAt: null,
          leaseId: null,
          processedAt: input.now,
          lastError: input.error,
        })
        .where(and(
          eq(stripeWebhookEvents.eventId, input.eventId),
          eq(stripeWebhookEvents.status, 'processing'),
          eq(stripeWebhookEvents.leaseId, input.leaseId),
        ))
        .returning({ eventId: stripeWebhookEvents.eventId })
      return failed.length > 0
    },
  }
}

export async function runStripeWebhookInbox<T>(
  store: StripeWebhookInboxStore,
  input: { eventId: string, eventType: string },
  process: () => Promise<T>,
  options: {
    leaseMs?: number
    now?: () => Date
    createLeaseId?: () => string
  } = {},
): Promise<StripeWebhookInboxResult<T>> {
  const now = options.now?.() ?? new Date()
  const leaseId = options.createLeaseId?.() ?? crypto.randomUUID()
  let ownsLease = await store.start({ ...input, leaseId, now })

  if (!ownsLease) {
    const existing = await store.read(input.eventId)
    if (!existing)
      throw new Error(`Stripe webhook inbox row disappeared for ${input.eventId}`)
    if (existing.eventType !== input.eventType)
      throw new Error(`Stripe webhook event type mismatch for ${input.eventId}`)
    if (existing.status === 'completed')
      return { outcome: 'deduped' }

    const leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS
    ownsLease = await store.retry({
      ...input,
      leaseId,
      now,
      staleBefore: new Date(now.getTime() - leaseMs),
    })
    if (!ownsLease)
      return { outcome: 'busy' }
  }

  try {
    const value = await process()
    const completed = await store.complete({ eventId: input.eventId, leaseId, now: options.now?.() ?? new Date() })
    if (!completed)
      throw new Error(`Stripe webhook processing lease lost for ${input.eventId}`)
    return { outcome: 'processed', value }
  }
  catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, MAX_ERROR_LENGTH)
    try {
      await store.fail({ eventId: input.eventId, leaseId, now: options.now?.() ?? new Date(), error: message })
    }
    catch (stateError) {
      throw new AggregateError([error, stateError], `Stripe webhook ${input.eventId} failed and its inbox state could not be saved`)
    }
    throw error
  }
}
