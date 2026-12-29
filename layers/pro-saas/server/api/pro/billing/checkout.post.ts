import type { BillingCheckoutResponse } from '../../../../shared/billing-contracts'
import { billingCheckoutBodySchema } from '../../../../shared/billing-contracts'
import { ProError } from '../../../../shared/errors'
import { defineIdempotentHandler } from '../../../utils/handler'
import { createSiteScaledCheckoutSession } from '../../../utils/stripe-billing'
import { stripeBillingConfiguration } from '../../../utils/stripe-billing-config'
import { createStripeClient } from '../../../utils/stripe-webhook'

export default defineIdempotentHandler({
  team: { ability: 'manage-billing' },
  body: billingCheckoutBodySchema,
}, async ({ event, db, caller, team, body }): Promise<BillingCheckoutResponse> => {
  const config = stripeBillingConfiguration(useRuntimeConfig())
  if (config._tag === 'Disabled')
    throw new ProError('not_found', { message: 'Billing is not enabled.' })

  const stripe = createStripeClient(config.secretKey)
  return await createSiteScaledCheckoutSession({
    db,
    stripe,
    config,
    user: {
      id: caller.user.id,
      email: caller.user.email,
      name: caller.user.name,
    },
    teamId: team.team.teamId,
    body,
    requestIdempotencyKey: getRequestHeader(event, 'idempotency-key'),
  })
}, { scope: 'billing-checkout' })
