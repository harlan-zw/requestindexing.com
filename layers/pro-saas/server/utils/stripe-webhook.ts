import type { StripeCheckoutDelivery, StripeSubscriptionDelivery, StripeSubscriptionSnapshot } from './stripe-reconciliation'
import Stripe from 'stripe'
import { z } from 'zod'
import { stripeBillingAccounts } from '#schema/pro'

const subscriptionStatus = z.enum(stripeBillingAccounts.stripeStatus.enumValues)
const collectionMethod = z.enum(stripeBillingAccounts.stripeCollectionMethod.enumValues)

const subscriptionDelivery = z.object({
  id: z.string().startsWith('evt_'),
  type: z.enum([
    'customer.subscription.created',
    'customer.subscription.updated',
    'customer.subscription.deleted',
    'customer.subscription.paused',
    'customer.subscription.resumed',
  ]),
  data: z.object({
    object: z.object({
      object: z.literal('subscription'),
      id: z.string().startsWith('sub_'),
      customer: z.string().startsWith('cus_'),
    }),
  }),
})

const positiveIntString = z.string().regex(/^[1-9]\d{0,14}$/).transform(Number)

const checkoutCompletedDelivery = z.object({
  id: z.string().startsWith('evt_'),
  type: z.literal('checkout.session.completed'),
  data: z.object({
    object: z.object({
      object: z.literal('checkout.session'),
      mode: z.literal('subscription'),
      customer: z.string().startsWith('cus_'),
      subscription: z.string().startsWith('sub_'),
      metadata: z.object({
        userId: positiveIntString,
        teamId: positiveIntString.optional(),
      }),
    }),
  }),
})

const invoiceEvent = z.object({
  id: z.string().startsWith('evt_'),
  type: z.enum(['invoice.paid', 'invoice.payment_failed']),
  data: z.object({
    object: z.object({
      object: z.literal('invoice'),
      customer: z.string().startsWith('cus_'),
      subscription: z.union([z.string().startsWith('sub_'), z.object({ id: z.string().startsWith('sub_') })]).nullable().optional(),
      parent: z.object({
        subscription_details: z.object({
          subscription: z.union([z.string().startsWith('sub_'), z.object({ id: z.string().startsWith('sub_') })]).nullable().optional(),
        }).nullable().optional(),
      }).nullable().optional(),
    }),
  }),
})

export type VerifiedStripeDelivery
  = | { _tag: 'Invalid' }
    | { _tag: 'Ignored', eventId: string, eventType: string }
    | { _tag: 'Subscription', eventType: string, delivery: StripeSubscriptionDelivery }
    | { _tag: 'CheckoutCompleted', eventType: string, delivery: StripeCheckoutDelivery }

export function sandboxStripeConfiguration(config: { stripeReconciliationEnabled: unknown, stripeSecretKey: string, stripeWebhookSecret: string }) {
  if (config.stripeReconciliationEnabled !== true && config.stripeReconciliationEnabled !== 'true')
    return { _tag: 'Disabled' as const }
  if (!/^(?:sk|rk)_test_/.test(config.stripeSecretKey) || !config.stripeWebhookSecret.startsWith('whsec_'))
    return { _tag: 'Disabled' as const }
  return { _tag: 'Sandbox' as const, key: config.stripeSecretKey, webhookSecret: config.stripeWebhookSecret }
}

export function createStripeClient(key: string): Stripe {
  return new Stripe(key, { httpClient: Stripe.createFetchHttpClient(), maxNetworkRetries: 0, timeout: 5_000 })
}

function subscriptionIdFromInvoiceObject(invoice: z.infer<typeof invoiceEvent>['data']['object']): string | null {
  const parentSub = invoice.parent?.subscription_details?.subscription
  if (typeof parentSub === 'string')
    return parentSub
  if (parentSub && typeof parentSub === 'object')
    return parentSub.id
  const legacySub = invoice.subscription
  if (typeof legacySub === 'string')
    return legacySub
  if (legacySub && typeof legacySub === 'object')
    return legacySub.id
  return null
}

export async function verifyStripeDelivery(
  stripe: Stripe,
  body: string,
  signature: string,
  secret: string,
  options: { expectedLivemode?: boolean } = {},
): Promise<VerifiedStripeDelivery> {
  const expectedLivemode = options.expectedLivemode ?? false
  const verification = await stripe.webhooks.constructEventAsync(body, signature, secret, undefined, Stripe.createSubtleCryptoProvider())
    .then(event => ({ _tag: 'Verified' as const, event }))
    .catch((error: unknown) => {
      if (error instanceof Stripe.errors.StripeSignatureVerificationError || error instanceof SyntaxError)
        return { _tag: 'Invalid' as const }
      throw error
    })
  if (verification._tag === 'Invalid' || verification.event.livemode !== expectedLivemode || verification.event.account || verification.event.context)
    return { _tag: 'Invalid' }

  const stripeEvent = verification.event

  const subParsed = subscriptionDelivery.safeParse(stripeEvent)
  if (subParsed.success) {
    const sub = subParsed.data.data.object
    return {
      _tag: 'Subscription',
      eventType: subParsed.data.type,
      delivery: { eventId: subParsed.data.id, customerId: sub.customer, subscriptionId: sub.id },
    }
  }

  const checkoutParsed = checkoutCompletedDelivery.safeParse(stripeEvent)
  if (checkoutParsed.success) {
    const session = checkoutParsed.data.data.object
    return {
      _tag: 'CheckoutCompleted',
      eventType: checkoutParsed.data.type,
      delivery: {
        eventId: checkoutParsed.data.id,
        customerId: session.customer,
        subscriptionId: session.subscription,
        userId: session.metadata.userId,
        teamId: session.metadata.teamId ?? null,
      },
    }
  }

  const invoiceParsed = invoiceEvent.safeParse(stripeEvent)
  if (invoiceParsed.success) {
    const subscriptionId = subscriptionIdFromInvoiceObject(invoiceParsed.data.data.object)
    if (subscriptionId) {
      return {
        _tag: 'Subscription',
        eventType: invoiceParsed.data.type,
        delivery: {
          eventId: invoiceParsed.data.id,
          customerId: invoiceParsed.data.data.object.customer,
          subscriptionId,
        },
      }
    }
  }

  return { _tag: 'Ignored', eventId: stripeEvent.id, eventType: stripeEvent.type }
}

export async function verifyStripeSubscriptionDelivery(
  stripe: Stripe,
  body: string,
  signature: string,
  secret: string,
): Promise<{ _tag: 'Invalid' | 'Ignored' } | { _tag: 'Subscription', delivery: StripeSubscriptionDelivery }> {
  const verified = await verifyStripeDelivery(stripe, body, signature, secret, { expectedLivemode: false })
  if (verified._tag === 'Invalid')
    return { _tag: 'Invalid' }
  if (verified._tag === 'Subscription')
    return { _tag: 'Subscription', delivery: verified.delivery }
  return { _tag: 'Ignored' }
}

export async function retrieveStripeSubscription(stripe: Stripe, id: string): Promise<StripeSubscriptionSnapshot> {
  const subscription = await stripe.subscriptions.retrieve(id)
  const firstItem = subscription.items?.data?.[0]
  const interval = firstItem?.price?.recurring?.interval
  const billingCycle = interval === 'year' ? 'annual' as const : interval === 'month' ? 'monthly' as const : null
  const legacyPeriodEnd = (subscription as Stripe.Subscription & { current_period_end?: number }).current_period_end
  const currentPeriodEnd = firstItem?.current_period_end ?? legacyPeriodEnd ?? null

  return {
    customerId: typeof subscription.customer === 'string' ? subscription.customer : subscription.customer.id,
    subscriptionId: subscription.id,
    status: subscriptionStatus.parse(subscription.status),
    collectionMethod: collectionMethod.parse(subscription.collection_method),
    collectionPaused: subscription.pause_collection !== null,
    live: subscription.livemode,
    billingCycle,
    siteQuantity: typeof firstItem?.quantity === 'number' ? firstItem.quantity : null,
    currentPeriodEnd: typeof currentPeriodEnd === 'number' ? currentPeriodEnd : null,
    cancelAtPeriodEnd: Boolean(subscription.cancel_at_period_end),
  }
}
