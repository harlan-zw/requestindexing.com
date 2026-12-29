import type { BillingCycle } from '../../shared/billing-pricing'
import { and, eq, exists, isNull, ne, notExists, or, sql } from 'drizzle-orm'
import { stripeBillingAccounts, stripeWebhookReceipts, users } from '#schema/pro'

export interface StripeSubscriptionDelivery {
  eventId: string
  customerId: string
  subscriptionId: string
}

export interface StripeCheckoutDelivery extends StripeSubscriptionDelivery {
  userId: number
  teamId: number | null
}

export interface StripeSubscriptionSnapshot {
  customerId: string
  subscriptionId: string
  status: NonNullable<typeof stripeBillingAccounts.$inferSelect.stripeStatus>
  collectionMethod: NonNullable<typeof stripeBillingAccounts.$inferSelect.stripeCollectionMethod>
  collectionPaused: boolean
  live: boolean
  billingCycle?: BillingCycle | null
  siteQuantity?: number | null
  currentPeriodEnd?: number | null
  cancelAtPeriodEnd?: boolean
}

export interface ReconcileStripeOptions {
  expectedLive?: boolean
}

function mirrorFields(current: StripeSubscriptionSnapshot, eventId: string) {
  return {
    stripeStatus: current.status,
    stripeCollectionMethod: current.collectionMethod,
    stripeCollectionPaused: current.collectionPaused,
    ...(current.billingCycle !== undefined ? { billingCycle: current.billingCycle } : {}),
    ...(current.siteQuantity !== undefined ? { siteQuantity: current.siteQuantity } : {}),
    ...(current.currentPeriodEnd !== undefined ? { currentPeriodEnd: current.currentPeriodEnd } : {}),
    ...(current.cancelAtPeriodEnd !== undefined ? { cancelAtPeriodEnd: current.cancelAtPeriodEnd } : {}),
    lastReconciledEventId: eventId,
    reconciledAt: sql<number>`unixepoch()`,
  }
}

export async function reconcileStripeSubscription(
  db: ReturnType<typeof useDrizzle>,
  delivery: StripeSubscriptionDelivery,
  retrieve: (id: string) => Promise<StripeSubscriptionSnapshot>,
  options: ReconcileStripeOptions = {},
): Promise<{ _tag: 'Duplicate' | 'Unbound' | 'Mismatch' | 'Reconciled' | 'Retry' }> {
  const expectedLive = options.expectedLive ?? false
  const { eventId, customerId, subscriptionId } = delivery
  const receipt = db.select({ eventId: stripeWebhookReceipts.eventId })
    .from(stripeWebhookReceipts)
    .where(eq(stripeWebhookReceipts.eventId, eventId))
  if (await receipt.get())
    return { _tag: 'Duplicate' }

  const matches = and(
    eq(stripeBillingAccounts.customerId, customerId),
    eq(stripeBillingAccounts.subscriptionId, subscriptionId),
  )
  const account = await db.select({
    id: stripeBillingAccounts.id,
    lastEventId: stripeBillingAccounts.lastReconciledEventId,
  }).from(stripeBillingAccounts).where(matches).get()
  if (!account)
    return { _tag: 'Unbound' }

  const current = await retrieve(subscriptionId)
  if (current.live !== expectedLive || current.customerId !== customerId || current.subscriptionId !== subscriptionId)
    return { _tag: 'Mismatch' }

  // Commit the mirror and its receipt together. Retry if a parallel read wrote
  // first, so an older Stripe response cannot replace a newer snapshot.
  const [updated] = await db.batch([
    db.update(stripeBillingAccounts)
      .set(mirrorFields(current, eventId))
      .where(and(
        matches,
        eq(stripeBillingAccounts.id, account.id),
        sql`${stripeBillingAccounts.lastReconciledEventId} IS ${account.lastEventId}`,
        notExists(receipt),
      ))
      .returning({ id: stripeBillingAccounts.id }),
    db.insert(stripeWebhookReceipts).select(db.select({
      eventId: sql<string>`${eventId}`.as('event_id'),
      billingAccountId: stripeBillingAccounts.id,
      reconciledAt: sql<number>`${stripeBillingAccounts.reconciledAt}`.as('reconciled_at'),
    }).from(stripeBillingAccounts).where(and(
      eq(stripeBillingAccounts.id, account.id),
      eq(stripeBillingAccounts.lastReconciledEventId, eventId),
    ))).onConflictDoNothing({ target: stripeWebhookReceipts.eventId }),
  ])

  if (updated.length)
    return { _tag: 'Reconciled' }
  return { _tag: await receipt.get() ? 'Duplicate' : 'Retry' }
}

/**
 * Binds a completed Checkout subscription to the paying owner and reconciles
 * the authoritative Stripe subscription state in one D1 batch.
 */
export async function bindAndReconcileCheckoutSubscription(
  db: ReturnType<typeof useDrizzle>,
  delivery: StripeCheckoutDelivery,
  retrieve: (id: string) => Promise<StripeSubscriptionSnapshot>,
  options: ReconcileStripeOptions = {},
): Promise<{ _tag: 'Duplicate' | 'Unbound' | 'Mismatch' | 'Reconciled' | 'Retry' }> {
  const expectedLive = options.expectedLive ?? false
  const { eventId, customerId, subscriptionId, userId, teamId } = delivery

  const receipt = db.select({ eventId: stripeWebhookReceipts.eventId })
    .from(stripeWebhookReceipts)
    .where(eq(stripeWebhookReceipts.eventId, eventId))
  if (await receipt.get())
    return { _tag: 'Duplicate' }

  const user = await db.select({
    userId: users.userId,
    stripeCustomerId: users.stripeCustomerId,
  }).from(users).where(eq(users.userId, userId)).get()
  if (!user)
    return { _tag: 'Unbound' }
  if (user.stripeCustomerId && user.stripeCustomerId !== customerId)
    return { _tag: 'Mismatch' }

  // Reject cross-user ownership conflicts on customerId or subscriptionId
  // before touching Stripe or writing to D1.
  const [otherCustomerUser, otherAccount] = await Promise.all([
    db.select({ userId: users.userId })
      .from(users)
      .where(and(eq(users.stripeCustomerId, customerId), ne(users.userId, userId)))
      .get(),
    db.select({ id: stripeBillingAccounts.id })
      .from(stripeBillingAccounts)
      .where(and(
        ne(stripeBillingAccounts.userId, userId),
        or(
          eq(stripeBillingAccounts.customerId, customerId),
          eq(stripeBillingAccounts.subscriptionId, subscriptionId),
        ),
      ))
      .get(),
  ])
  if (otherCustomerUser || otherAccount)
    return { _tag: 'Mismatch' }

  const current = await retrieve(subscriptionId)
  if (current.live !== expectedLive || current.customerId !== customerId || current.subscriptionId !== subscriptionId)
    return { _tag: 'Mismatch' }

  const existing = await db.select({
    id: stripeBillingAccounts.id,
    customerId: stripeBillingAccounts.customerId,
    lastEventId: stripeBillingAccounts.lastReconciledEventId,
  }).from(stripeBillingAccounts).where(eq(stripeBillingAccounts.userId, userId)).get()

  if (existing && existing.customerId !== customerId)
    return { _tag: 'Mismatch' }

  if (existing) {
    const [updated] = await db.batch([
      db.update(stripeBillingAccounts)
        .set({
          subscriptionId,
          ...(teamId !== null ? { teamId } : {}),
          ...mirrorFields(current, eventId),
        })
        .where(and(
          eq(stripeBillingAccounts.id, existing.id),
          eq(stripeBillingAccounts.customerId, customerId),
          sql`${stripeBillingAccounts.lastReconciledEventId} IS ${existing.lastEventId}`,
          notExists(receipt),
        ))
        .returning({ id: stripeBillingAccounts.id }),
      db.insert(stripeWebhookReceipts).select(db.select({
        eventId: sql<string>`${eventId}`.as('event_id'),
        billingAccountId: stripeBillingAccounts.id,
        reconciledAt: sql<number>`${stripeBillingAccounts.reconciledAt}`.as('reconciled_at'),
      }).from(stripeBillingAccounts).where(and(
        eq(stripeBillingAccounts.id, existing.id),
        eq(stripeBillingAccounts.lastReconciledEventId, eventId),
      ))).onConflictDoNothing({ target: stripeWebhookReceipts.eventId }),
    ])
    if (updated.length)
      return { _tag: 'Reconciled' }
    return { _tag: await receipt.get() ? 'Duplicate' : 'Retry' }
  }

  const accountId = crypto.randomUUID()
  const nowSeconds = Math.floor(Date.now() / 1000)
  // Insert the billing account first, then gate both the users mirror and the
  // receipt on that exact row existing so a conflict no-op cannot mutate users.
  const [inserted] = await db.batch([
    db.insert(stripeBillingAccounts)
      .values({
        id: accountId,
        userId,
        teamId,
        customerId,
        subscriptionId,
        stripeStatus: current.status,
        stripeCollectionMethod: current.collectionMethod,
        stripeCollectionPaused: current.collectionPaused,
        billingCycle: current.billingCycle ?? null,
        siteQuantity: current.siteQuantity ?? null,
        currentPeriodEnd: current.currentPeriodEnd ?? null,
        cancelAtPeriodEnd: current.cancelAtPeriodEnd ?? false,
        lastReconciledEventId: eventId,
        reconciledAt: nowSeconds,
      })
      .onConflictDoNothing()
      .returning({ id: stripeBillingAccounts.id }),
    db.update(users)
      .set({ stripeCustomerId: customerId })
      .where(and(
        eq(users.userId, userId),
        isNull(users.stripeCustomerId),
        exists(db.select({ id: stripeBillingAccounts.id })
          .from(stripeBillingAccounts)
          .where(and(
            eq(stripeBillingAccounts.id, accountId),
            eq(stripeBillingAccounts.userId, userId),
            eq(stripeBillingAccounts.customerId, customerId),
          ))),
      )),
    db.insert(stripeWebhookReceipts).select(db.select({
      eventId: sql<string>`${eventId}`.as('event_id'),
      billingAccountId: stripeBillingAccounts.id,
      reconciledAt: sql<number>`${stripeBillingAccounts.reconciledAt}`.as('reconciled_at'),
    }).from(stripeBillingAccounts).where(and(
      eq(stripeBillingAccounts.id, accountId),
      eq(stripeBillingAccounts.lastReconciledEventId, eventId),
    ))).onConflictDoNothing({ target: stripeWebhookReceipts.eventId }),
  ])

  if (inserted.length)
    return { _tag: 'Reconciled' }
  return { _tag: await receipt.get() ? 'Duplicate' : 'Retry' }
}
