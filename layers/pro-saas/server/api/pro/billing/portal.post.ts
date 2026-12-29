import type { BillingPortalResponse } from '../../../../shared/billing-contracts'
import { ProError } from '../../../../shared/errors'
import { defineProApiHandler } from '../../../utils/handler'
import { createTeamBillingPortalSession } from '../../../utils/stripe-billing'
import { stripeBillingConfiguration } from '../../../utils/stripe-billing-config'
import { createStripeClient } from '../../../utils/stripe-webhook'

export default defineProApiHandler({
  team: { ability: 'manage-billing' },
}, async ({ event, db, caller }): Promise<BillingPortalResponse> => {
  const config = stripeBillingConfiguration(useRuntimeConfig())
  if (config._tag === 'Disabled')
    throw new ProError('not_found', { message: 'Billing is not enabled.' })

  const stripe = createStripeClient(config.secretKey)
  return await createTeamBillingPortalSession({
    db,
    stripe,
    config,
    userId: caller.user.id,
    requestIdempotencyKey: getRequestHeader(event, 'idempotency-key'),
  })
})
