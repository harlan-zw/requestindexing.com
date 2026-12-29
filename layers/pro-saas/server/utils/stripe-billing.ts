import type Stripe from 'stripe'
import type { BillingCheckoutBody, BillingCheckoutResponse, BillingPortalResponse, BillingStatusResponse, BillingSubscriptionView } from '../../shared/billing-contracts'
import type { StripeBillingConfig } from './stripe-billing-config'
import { and, count, eq, isNull } from 'drizzle-orm'
import { useGscdumpClient } from '#layers/pro-gsc/server/utils/gscdump-client'
import { readOptionalUserEntitlements } from '#layers/pro-gsc/server/utils/user-entitlements'
import { freeAllowanceView } from '#layers/pro-gsc/shared/free-allowance'
import { sites, stripeBillingAccounts, teams, users } from '#schema/pro'
import { isActiveSubscriptionStatus, resolveBillingAction } from '../../shared/billing-pricing'
import { ProError } from '../../shared/errors'
import { createBillingIdempotencyKey, safeDashboardRedirectPath } from './stripe-billing-config'

type EnabledStripeBillingConfig = Extract<StripeBillingConfig, { _tag: 'Enabled' }>

const BILLING_SETTINGS_PATH = '/pro/dashboard/settings/billing'

/**
 * Counts active Sites across every Team owned by the paying user so an
 * account-scoped subscription always matches the owner's full Site portfolio.
 */
export async function countOwnerActiveSites(db: ReturnType<typeof useDrizzle>, ownerUserId: number): Promise<number> {
  const row = await db.select({ n: count() })
    .from(sites)
    .innerJoin(teams, eq(sites.teamId, teams.teamId))
    .where(and(eq(teams.ownerId, ownerUserId), eq(sites.active, true)))
    .get()
  return Number(row?.n ?? 0)
}

export async function ensureStripeCustomerForUser(input: {
  db: ReturnType<typeof useDrizzle>
  stripe: Stripe
  user: { id: number, email: string | null, name: string | null }
  existingCustomerId: string | null
}): Promise<string> {
  if (input.existingCustomerId)
    return input.existingCustomerId

  const customer = await input.stripe.customers.create(
    {
      email: input.user.email ?? undefined,
      name: input.user.name ?? undefined,
      metadata: {
        userId: String(input.user.id),
        source: 'request_indexing_billing',
      },
    },
    { idempotencyKey: await createBillingIdempotencyKey('ri-customer', [String(input.user.id)]) },
  )

  await input.db.update(users)
    .set({ stripeCustomerId: customer.id })
    .where(and(eq(users.userId, input.user.id), isNull(users.stripeCustomerId)))

  const stored = await input.db.select({ stripeCustomerId: users.stripeCustomerId })
    .from(users)
    .where(eq(users.userId, input.user.id))
    .get()
  return stored?.stripeCustomerId ?? customer.id
}

export async function readTeamBillingStatus(input: {
  db: ReturnType<typeof useDrizzle>
  userId: number
  teamId: number
  onEntitlementsUnavailable?: (reason: string) => void
}): Promise<BillingStatusResponse> {
  const [userRow, accountRow, siteCount] = await Promise.all([
    input.db.select({
      gscdumpUserId: users.gscdumpUserId,
      stripeCustomerId: users.stripeCustomerId,
    }).from(users).where(eq(users.userId, input.userId)).get(),
    input.db.select({
      customerId: stripeBillingAccounts.customerId,
      stripeStatus: stripeBillingAccounts.stripeStatus,
      stripeCollectionMethod: stripeBillingAccounts.stripeCollectionMethod,
      stripeCollectionPaused: stripeBillingAccounts.stripeCollectionPaused,
      billingCycle: stripeBillingAccounts.billingCycle,
      siteQuantity: stripeBillingAccounts.siteQuantity,
      currentPeriodEnd: stripeBillingAccounts.currentPeriodEnd,
      cancelAtPeriodEnd: stripeBillingAccounts.cancelAtPeriodEnd,
      reconciledAt: stripeBillingAccounts.reconciledAt,
    }).from(stripeBillingAccounts).where(eq(stripeBillingAccounts.userId, input.userId)).get(),
    countOwnerActiveSites(input.db, input.userId),
  ])

  const entitlementsRead = await readOptionalUserEntitlements(userRow?.gscdumpUserId, useGscdumpClient)
  if (entitlementsRead._tag === 'Unavailable')
    input.onEntitlementsUnavailable?.(entitlementsRead.reason)

  const hasCustomer = Boolean(accountRow?.customerId ?? userRow?.stripeCustomerId)
  const subscription: BillingSubscriptionView | null = accountRow
    ? {
        status: accountRow.stripeStatus ?? null,
        collectionMethod: accountRow.stripeCollectionMethod ?? null,
        collectionPaused: Boolean(accountRow.stripeCollectionPaused),
        billingCycle: accountRow.billingCycle ?? null,
        siteQuantity: accountRow.siteQuantity ?? null,
        currentPeriodEnd: accountRow.currentPeriodEnd ?? null,
        cancelAtPeriodEnd: Boolean(accountRow.cancelAtPeriodEnd),
        reconciledAt: accountRow.reconciledAt ?? null,
      }
    : null

  return {
    enabled: true,
    teamId: input.teamId,
    siteCount,
    hasCustomer,
    subscription,
    action: resolveBillingAction({
      status: subscription?.status ?? null,
      hasCustomer,
    }),
    allowance: freeAllowanceView(entitlementsRead),
  }
}

export async function createSiteScaledCheckoutSession(input: {
  db: ReturnType<typeof useDrizzle>
  stripe: Stripe
  config: EnabledStripeBillingConfig
  user: { id: number, email: string | null, name: string | null }
  teamId: number
  body: BillingCheckoutBody
  requestIdempotencyKey?: string | null
}): Promise<BillingCheckoutResponse> {
  const priceId = input.config.priceIds[input.body.cycle]
  if (!priceId) {
    throw new ProError('conflict', {
      statusCode: 503,
      message: 'Billing price is not configured for this cycle yet.',
    })
  }

  const [userRow, accountRow, siteCount] = await Promise.all([
    input.db.select({ stripeCustomerId: users.stripeCustomerId })
      .from(users)
      .where(eq(users.userId, input.user.id))
      .get(),
    input.db.select({
      customerId: stripeBillingAccounts.customerId,
      stripeStatus: stripeBillingAccounts.stripeStatus,
    }).from(stripeBillingAccounts).where(eq(stripeBillingAccounts.userId, input.user.id)).get(),
    countOwnerActiveSites(input.db, input.user.id),
  ])

  if (isActiveSubscriptionStatus(accountRow?.stripeStatus)) {
    throw new ProError('conflict', {
      message: 'This account already has a subscription. Use the billing portal to manage it.',
    })
  }

  const customerId = await ensureStripeCustomerForUser({
    db: input.db,
    stripe: input.stripe,
    user: input.user,
    existingCustomerId: accountRow?.customerId ?? userRow?.stripeCustomerId ?? null,
  })

  const quantity = Math.max(1, siteCount)
  const returnPath = safeDashboardRedirectPath(input.body.returnTo) ?? `${BILLING_SETTINGS_PATH}?checkout=success`
  const cancelPath = safeDashboardRedirectPath(input.body.cancelTo) ?? `${BILLING_SETTINGS_PATH}?checkout=canceled`

  const params: Stripe.Checkout.SessionCreateParams = {
    mode: 'subscription',
    customer: customerId,
    line_items: [{ price: priceId, quantity }],
    metadata: {
      userId: String(input.user.id),
      teamId: String(input.teamId),
      billingCycle: input.body.cycle,
    },
    subscription_data: {
      metadata: {
        userId: String(input.user.id),
        teamId: String(input.teamId),
        billingCycle: input.body.cycle,
      },
    },
    customer_update: { address: 'auto', name: 'auto' },
    billing_address_collection: 'required',
    allow_promotion_codes: false,
    success_url: `${input.config.baseUrl}${returnPath}`,
    cancel_url: `${input.config.baseUrl}${cancelPath}`,
  }

  const idempotencyKey = input.requestIdempotencyKey
    ? await createBillingIdempotencyKey('ri-checkout', [input.requestIdempotencyKey, JSON.stringify(params)])
    : `ri-checkout-${crypto.randomUUID()}`
  const session = await input.stripe.checkout.sessions.create(params, { idempotencyKey })
  if (!session.url) {
    throw new ProError('internal_error', {
      message: 'Stripe did not return a checkout link.',
    })
  }

  return {
    url: session.url,
    mode: 'checkout',
    cycle: input.body.cycle,
    siteCount,
  }
}

export async function createTeamBillingPortalSession(input: {
  db: ReturnType<typeof useDrizzle>
  stripe: Stripe
  config: EnabledStripeBillingConfig
  userId: number
  requestIdempotencyKey?: string | null
}): Promise<BillingPortalResponse> {
  const [userRow, accountRow] = await Promise.all([
    input.db.select({ stripeCustomerId: users.stripeCustomerId })
      .from(users)
      .where(eq(users.userId, input.userId))
      .get(),
    input.db.select({ customerId: stripeBillingAccounts.customerId })
      .from(stripeBillingAccounts)
      .where(eq(stripeBillingAccounts.userId, input.userId))
      .get(),
  ])

  const customerId = accountRow?.customerId ?? userRow?.stripeCustomerId ?? null
  if (!customerId) {
    throw new ProError('validation_failed', {
      message: 'No billing account exists for this Team yet.',
    })
  }

  const returnUrl = `${input.config.baseUrl}${BILLING_SETTINGS_PATH}`
  const idempotencyKey = input.requestIdempotencyKey
    ? await createBillingIdempotencyKey('ri-portal', [input.requestIdempotencyKey, customerId, returnUrl])
    : `ri-portal-${crypto.randomUUID()}`
  const session = await input.stripe.billingPortal.sessions.create(
    {
      customer: customerId,
      return_url: returnUrl,
    },
    { idempotencyKey },
  )

  return { url: session.url }
}
