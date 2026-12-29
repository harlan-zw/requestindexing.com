import type { MeteredEntitlements } from '#layers/pro-gsc/shared/free-allowance'
import { describe, expect, it } from 'vitest'
import {
  allowanceUpgradeTrigger,
  calculateSiteScaledPriceCents,
  formatUsdCents,
  isLimitHoldReason,
  REQUEST_INDEXING_PRICING,
  resolveBillingAction,
  siteScaledPriceBreakdown,
} from './billing-pricing'

describe('site-scaled billing pricing', () => {
  it.each([
    { sites: 0, cycle: 'monthly' as const, expectedCents: 1_900 },
    { sites: 1, cycle: 'monthly' as const, expectedCents: 1_900 },
    { sites: 5, cycle: 'monthly' as const, expectedCents: 1_900 },
    { sites: 6, cycle: 'monthly' as const, expectedCents: 2_300 },
    { sites: 25, cycle: 'monthly' as const, expectedCents: 9_900 },
    { sites: 26, cycle: 'monthly' as const, expectedCents: 10_100 },
    { sites: 5, cycle: 'annual' as const, expectedCents: 19_000 },
    { sites: 6, cycle: 'annual' as const, expectedCents: 23_000 },
  ])('calculates $expectedCents cents for $sites Sites ($cycle)', ({ sites, cycle, expectedCents }) => {
    expect(calculateSiteScaledPriceCents(sites, cycle)).toBe(expectedCents)
  })

  it('returns itemized breakdown across base and graduated bands', () => {
    const breakdown = siteScaledPriceBreakdown(28, 'monthly')
    expect(breakdown.siteCount).toBe(28)
    expect(breakdown.base).toEqual({
      sites: REQUEST_INDEXING_PRICING.includedSites,
      amountCents: 1_900,
    })
    expect(breakdown.additional).toEqual([
      { fromSite: 6, toSite: 25, sites: 20, unitAmountCents: 400, amountCents: 8_000 },
      { fromSite: 26, toSite: null, sites: 3, unitAmountCents: 200, amountCents: 600 },
    ])
    expect(breakdown.totalCents).toBe(10_500)
  })

  it('rejects non-finite site counts', () => {
    expect(() => calculateSiteScaledPriceCents(Number.NaN, 'monthly')).toThrow(TypeError)
  })

  it('formats whole-dollar and fractional USD amounts', () => {
    expect(formatUsdCents(1_900)).toBe('$19')
    expect(formatUsdCents(19_000)).toBe('$190')
    expect(formatUsdCents(1_950)).toBe('$19.50')
  })
})

describe('billing action policy', () => {
  it.each([
    { status: null, hasCustomer: false, expected: { mode: 'checkout', intent: 'subscribe' } },
    { status: 'canceled' as const, hasCustomer: true, expected: { mode: 'checkout', intent: 'resubscribe' } },
    { status: 'incomplete_expired' as const, hasCustomer: true, expected: { mode: 'checkout', intent: 'resubscribe' } },
    { status: 'active' as const, hasCustomer: true, expected: { mode: 'portal', intent: 'manage' } },
    { status: 'trialing' as const, hasCustomer: true, expected: { mode: 'portal', intent: 'manage' } },
    { status: 'past_due' as const, hasCustomer: true, expected: { mode: 'portal', intent: 'update_payment' } },
    { status: 'unpaid' as const, hasCustomer: true, expected: { mode: 'portal', intent: 'update_payment' } },
    { status: 'paused' as const, hasCustomer: true, expected: { mode: 'portal', intent: 'manage' } },
    { status: 'incomplete' as const, hasCustomer: true, expected: { mode: 'portal', intent: 'update_payment' } },
  ])('maps status $status to $expected.mode ($expected.intent)', ({ status, hasCustomer, expected }) => {
    expect(resolveBillingAction({ status, hasCustomer })).toEqual(expected)
  })
})

describe('free allowance threshold and hold upgrade triggers', () => {
  const baseEntitlements: MeteredEntitlements = {
    mode: 'metered',
    phase: 'beta',
    heldSites: [],
    sizeLimitRowsPerDay: 50_000,
    meters: {
      sites: { used: 1, allowance: 3 },
      preservedRows: { used: 100, allowance: 10_000 },
      urlInspections: { used: 50, allowance: 500, resetsAt: '2027-01-01' },
    },
  }

  it('returns null when every meter is below 80%', () => {
    expect(allowanceUpgradeTrigger(baseEntitlements)).toBeNull()
  })

  it('triggers at 80% warning when a meter nears its Free allowance', () => {
    const near: MeteredEntitlements = {
      ...baseEntitlements,
      meters: {
        ...baseEntitlements.meters,
        urlInspections: { used: 400, allowance: 500, resetsAt: '2027-01-01' },
      },
    }
    expect(allowanceUpgradeTrigger(near)).toEqual({
      level: 'warning',
      threshold: 80,
      meter: 'url_inspections',
      percent: 80,
    })
  })

  it('prioritizes 100% reached over 80% warning across meters', () => {
    const reached: MeteredEntitlements = {
      ...baseEntitlements,
      meters: {
        sites: { used: 3, allowance: 3 },
        preservedRows: { used: 8_500, allowance: 10_000 },
        urlInspections: { used: 450, allowance: 500, resetsAt: '2027-01-01' },
      },
    }
    expect(allowanceUpgradeTrigger(reached)).toEqual({
      level: 'reached',
      threshold: 100,
      meter: 'sites',
      percent: 100,
    })
  })

  it('distinguishes limit-based holds from measurement holds', () => {
    expect(isLimitHoldReason('size_limit')).toBe(true)
    expect(isLimitHoldReason('sitemap_limit')).toBe(true)
    expect(isLimitHoldReason('size_unknown')).toBe(false)
    expect(isLimitHoldReason('size_pending')).toBe(false)
  })
})
