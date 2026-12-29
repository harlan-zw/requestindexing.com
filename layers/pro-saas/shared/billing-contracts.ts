import type { FreeAllowanceView } from '#layers/pro-gsc/shared/free-allowance'
import type { BillingAction, BillingCycle, StripeSubscriptionStatus } from './billing-pricing'
import { z } from 'zod'

export const billingCycleSchema = z.enum(['monthly', 'annual'])

export const billingCheckoutBodySchema = z.object({
  cycle: billingCycleSchema.default('monthly'),
  returnTo: z.string().max(500).optional(),
  cancelTo: z.string().max(500).optional(),
})

export type BillingCheckoutBody = z.infer<typeof billingCheckoutBodySchema>

export interface BillingSubscriptionView {
  status: StripeSubscriptionStatus | null
  collectionMethod: 'charge_automatically' | 'send_invoice' | null
  collectionPaused: boolean
  billingCycle: BillingCycle | null
  siteQuantity: number | null
  currentPeriodEnd: number | null
  cancelAtPeriodEnd: boolean
  reconciledAt: number | null
}

export interface BillingStatusResponse {
  enabled: true
  teamId: number
  siteCount: number
  hasCustomer: boolean
  subscription: BillingSubscriptionView | null
  action: BillingAction
  allowance: FreeAllowanceView
}

export interface BillingCheckoutResponse {
  url: string
  mode: 'checkout'
  cycle: BillingCycle
  siteCount: number
}

export interface BillingPortalResponse {
  url: string
}
