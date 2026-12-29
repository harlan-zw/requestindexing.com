import { assertBodySize, createError, defineEventHandler, getHeader, readRawBody, setHeader } from 'h3'
import { stripeWebhookConfiguration } from '../../utils/stripe-billing-config'
import { bindAndReconcileCheckoutSubscription, reconcileStripeSubscription } from '../../utils/stripe-reconciliation'
import { createStripeClient, retrieveStripeSubscription, verifyStripeDelivery } from '../../utils/stripe-webhook'
import { createStripeWebhookInboxStore, runStripeWebhookInbox } from '../../utils/stripe-webhook-inbox'

export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const config = stripeWebhookConfiguration(useRuntimeConfig())
  if (config._tag === 'Disabled')
    throw createError({ statusCode: 404 })

  const signature = getHeader(event, 'stripe-signature')
  if (!signature)
    throw createError({ statusCode: 400, statusMessage: 'Stripe signature required.' })

  assertBodySize(event, 1024 * 1024)
  const body = await readRawBody(event)
  if (!body)
    throw createError({ statusCode: 400, statusMessage: 'Stripe event required.' })

  const stripe = createStripeClient(config.key)
  const verified = await verifyStripeDelivery(stripe, body, signature, config.webhookSecret, {
    expectedLivemode: config.livemode,
  })
  if (verified._tag === 'Invalid')
    throw createError({ statusCode: 400, statusMessage: 'Invalid Stripe event.' })

  // Ignore unhandled events before touching the inbox so future handlers or
  // enabling live billing can replay them without deduping against a no-op row.
  if (verified._tag === 'Ignored' || (verified._tag === 'CheckoutCompleted' && config._tag !== 'Billing'))
    return { received: true }

  const eventId = verified.delivery.eventId
  const db = useDrizzle(event)
  const inboxResult = await runStripeWebhookInbox(
    createStripeWebhookInboxStore(db),
    { eventId, eventType: verified.eventType },
    async () => {
      if (verified._tag === 'CheckoutCompleted') {
        const status = await bindAndReconcileCheckoutSubscription(
          db,
          verified.delivery,
          id => retrieveStripeSubscription(stripe, id),
          { expectedLive: config.livemode },
        )
        if (status._tag === 'Retry')
          throw createError({ statusCode: 503, statusMessage: 'Retry Stripe reconciliation.' })
        if (status._tag === 'Mismatch')
          throw createError({ statusCode: 409, statusMessage: 'Stripe subscription binding changed.' })
      }
      else {
        const status = await reconcileStripeSubscription(
          db,
          verified.delivery,
          id => retrieveStripeSubscription(stripe, id),
          { expectedLive: config.livemode },
        )
        if (status._tag === 'Retry')
          throw createError({ statusCode: 503, statusMessage: 'Retry Stripe reconciliation.' })
        if (status._tag === 'Mismatch')
          throw createError({ statusCode: 409, statusMessage: 'Stripe subscription binding changed.' })
      }
      return { received: true }
    },
  )

  if (inboxResult.outcome === 'deduped')
    return { received: true, deduped: true }
  if (inboxResult.outcome === 'busy')
    throw createError({ statusCode: 503, statusMessage: 'Stripe webhook is already processing.' })

  return inboxResult.value
})
