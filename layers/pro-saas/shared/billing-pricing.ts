// Pure site-scaled billing pricing, lifecycle action policy, and Free
// allowance upgrade triggers for Request Indexing.
//
// gscdump owns the Free allowance and Meters (gscdump.com ADR-0014). Request
// Indexing collects payment for multi-Site operators under its own Stripe
// brand. Catalog prices here power the UI preview; Stripe Price IDs configured
// in runtimeConfig are authoritative at Checkout.
import type { SiteHoldReason } from '@gscdump/contracts'
import type { MeteredEntitlements } from '#layers/pro-gsc/shared/free-allowance'

export type BillingCycle = 'monthly' | 'annual'

export type StripeSubscriptionStatus
  = | 'incomplete'
    | 'incomplete_expired'
    | 'trialing'
    | 'active'
    | 'past_due'
    | 'canceled'
    | 'unpaid'
    | 'paused'

export const REQUEST_INDEXING_PRICING = {
  currency: 'usd',
  includedSites: 5,
  baseMonthlyCents: 1_900,
  additionalBands: [
    { fromSite: 6, toSite: 25, monthlyUnitCents: 400 },
    { fromSite: 26, toSite: null, monthlyUnitCents: 200 },
  ],
} as const

export interface SiteScaledPriceBand {
  fromSite: number
  toSite: number | null
  sites: number
  unitAmountCents: number
  amountCents: number
}

export interface SiteScaledPriceBreakdown {
  cycle: BillingCycle
  siteCount: number
  base: {
    sites: number
    amountCents: number
  }
  additional: SiteScaledPriceBand[]
  totalCents: number
}

function cycleMultiplier(cycle: BillingCycle): number {
  return cycle === 'annual' ? 10 : 1
}

function billedSiteCount(siteCount: number): number {
  if (!Number.isFinite(siteCount))
    throw new TypeError('Site count must be a finite number.')
  return Math.max(1, Math.floor(siteCount))
}

export function siteScaledPriceBreakdown(siteCount: number, cycle: BillingCycle): SiteScaledPriceBreakdown {
  const normalizedCount = billedSiteCount(siteCount)
  const multiplier = cycleMultiplier(cycle)
  const additional: SiteScaledPriceBand[] = REQUEST_INDEXING_PRICING.additionalBands.map((band) => {
    const lastSite = band.toSite ?? normalizedCount
    const sites = Math.max(0, Math.min(normalizedCount, lastSite) - band.fromSite + 1)
    const unitAmountCents = band.monthlyUnitCents * multiplier
    return {
      fromSite: band.fromSite,
      toSite: band.toSite,
      sites,
      unitAmountCents,
      amountCents: sites * unitAmountCents,
    }
  })
  const baseAmountCents = REQUEST_INDEXING_PRICING.baseMonthlyCents * multiplier

  return {
    cycle,
    siteCount: normalizedCount,
    base: {
      sites: REQUEST_INDEXING_PRICING.includedSites,
      amountCents: baseAmountCents,
    },
    additional,
    totalCents: baseAmountCents + additional.reduce((sum, band) => sum + band.amountCents, 0),
  }
}

export function calculateSiteScaledPriceCents(siteCount: number, cycle: BillingCycle): number {
  return siteScaledPriceBreakdown(siteCount, cycle).totalCents
}

export function formatUsdCents(cents: number): string {
  const dollars = cents / 100
  const formatted = Number.isInteger(dollars)
    ? dollars.toLocaleString('en-US')
    : dollars.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return `$${formatted}`
}

export type BillingAction
  = | { mode: 'checkout', intent: 'subscribe' | 'resubscribe' }
    | { mode: 'portal', intent: 'manage' | 'update_payment' }

export function isActiveSubscriptionStatus(status: StripeSubscriptionStatus | null | undefined): boolean {
  return status === 'active'
    || status === 'trialing'
    || status === 'past_due'
    || status === 'unpaid'
    || status === 'paused'
    || status === 'incomplete'
}

export function resolveBillingAction(input: {
  status: StripeSubscriptionStatus | null | undefined
  hasCustomer: boolean
}): BillingAction {
  const { status, hasCustomer } = input
  if (status === 'past_due' || status === 'unpaid' || status === 'incomplete') {
    if (hasCustomer)
      return { mode: 'portal', intent: 'update_payment' }
  }
  if (status === 'active' || status === 'trialing' || status === 'paused') {
    if (hasCustomer)
      return { mode: 'portal', intent: 'manage' }
  }
  if (status === 'canceled' || status === 'incomplete_expired')
    return { mode: 'checkout', intent: 'resubscribe' }
  return { mode: 'checkout', intent: 'subscribe' }
}

export type AllowanceMeterKey = 'sites' | 'preserved_rows' | 'url_inspections'

export interface AllowanceUpgradeTrigger {
  level: 'warning' | 'reached'
  threshold: 80 | 100
  meter: AllowanceMeterKey
  percent: number
}

function meterPercent(used: number | null, allowance: number | null): number | null {
  if (used === null || allowance === null)
    return null
  if (allowance <= 0)
    return 100
  return Math.min(100, Math.round((used / allowance) * 100))
}

/**
 * Finds the highest-priority Free allowance threshold (100% before 80%) across
 * Sites, Preserved rows, and monthly URL Inspections. Returns null when every
 * metered allowance is under 80%.
 */
export function allowanceUpgradeTrigger(entitlements: MeteredEntitlements): AllowanceUpgradeTrigger | null {
  const candidates: Array<{ meter: AllowanceMeterKey, percent: number | null }> = [
    { meter: 'sites', percent: meterPercent(entitlements.meters.sites.used, entitlements.meters.sites.allowance) },
    { meter: 'preserved_rows', percent: meterPercent(entitlements.meters.preservedRows.used, entitlements.meters.preservedRows.allowance) },
    { meter: 'url_inspections', percent: meterPercent(entitlements.meters.urlInspections.used, entitlements.meters.urlInspections.allowance) },
  ]

  let warning: AllowanceUpgradeTrigger | null = null
  for (const candidate of candidates) {
    if (candidate.percent === null)
      continue
    if (candidate.percent >= 100) {
      return {
        level: 'reached',
        threshold: 100,
        meter: candidate.meter,
        percent: candidate.percent,
      }
    }
    if (candidate.percent >= 80 && !warning) {
      warning = {
        level: 'warning',
        threshold: 80,
        meter: candidate.meter,
        percent: candidate.percent,
      }
    }
  }

  return warning
}

/** Whether a Site hold is caused by Free allowance capacity rather than pending measurement. */
export function isLimitHoldReason(hold: SiteHoldReason): boolean {
  return hold === 'size_limit' || hold === 'sitemap_limit'
}
