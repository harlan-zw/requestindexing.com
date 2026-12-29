import type { BillingStatusResponse } from '../../../../shared/billing-contracts'
import { setResponseHeader } from 'h3'
import { ProError } from '../../../../shared/errors'
import { defineProApiHandler, getProLogger } from '../../../utils/handler'
import { readTeamBillingStatus } from '../../../utils/stripe-billing'
import { stripeBillingConfiguration } from '../../../utils/stripe-billing-config'

export default defineProApiHandler({
  team: { ability: 'manage-billing' },
}, async ({ db, caller, team, event }): Promise<BillingStatusResponse> => {
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  const config = stripeBillingConfiguration(useRuntimeConfig())
  if (config._tag === 'Disabled')
    throw new ProError('not_found', { message: 'Billing is not enabled.' })

  return await readTeamBillingStatus({
    db,
    userId: caller.user.id,
    teamId: team.team.teamId,
    onEntitlementsUnavailable: reason => getProLogger(event).warn('[pro/billing/status] gscdump entitlements unavailable:', reason),
  })
})
