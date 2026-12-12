import type { FleetGscSiteDataInput, FleetGscSiteInput } from './fleet-search-console'
import type { FleetDimensionSiteInput, FleetDimensionSitePayload } from './fleet-search-console-dimensions'
import { resolveCompareAligner } from '@nuxtseo/pro-search/shared/compare-align'
import { describe, expect, it } from 'vitest'
import {
  aggregateFleetDailySeries,
  aggregateFleetRollup,
  buildFleetSiteRows,
  resolveFleetTrendCompareAlignment,
  sanitizeFleetCompareMode,
  sanitizeFleetPeriod,
  sortFleetSiteRows,
} from './fleet-search-console'
import {
  aggregateFleetCountryRows,
  isFleetSearchConsolePath,
  mergeFleetPageRows,
  mergeFleetQueryRows,
} from './fleet-search-console-dimensions'

function makeGscSite(id: string, hostname: string): FleetGscSiteInput {
  return {
    id,
    gscdumpSiteId: `s_${id}`,
    label: hostname,
    hostname,
    syncStatus: 'synced',
    newestDateSynced: '2026-12-09',
    oldestDateSynced: '2025-11-01',
    lastSyncAt: Date.parse('2026-12-10T00:00:00Z'),
  }
}

describe('fleet-search-console', () => {
  it('classifies Request Indexing Search Console fleet routes', () => {
    expect(isFleetSearchConsolePath('/pro/dashboard/search-console/overview')).toBe(true)
    expect(isFleetSearchConsolePath('/pro/dashboard/search-console/queries')).toBe(true)
    expect(isFleetSearchConsolePath('/pro/dashboard/search-console/pages')).toBe(true)
    expect(isFleetSearchConsolePath('/pro/dashboard/search-console/countries')).toBe(true)
    expect(isFleetSearchConsolePath('/pro/dashboard/indexing')).toBe(false)
  })

  it('aggregates daily series, weighted position, and Site shares across Sites', () => {
    const a = makeGscSite('site_a', 'alpha.example.com')
    const b = makeGscSite('site_b', 'beta.example.com')
    const map = new Map<string, FleetGscSiteDataInput>([
      ['site_a', {
        gsc: {
          dates: [{ date: '2026-12-01', clicks: 80, impressions: 1000, ctr: 0.08, position: 2 }],
          prevDates: [{ date: '2026-11-01', clicks: 40, impressions: 500, ctr: 0.08, position: 3 }],
          period: { clicks: 80, impressions: 1000, ctr: 0.08, position: 2 },
          prevPeriod: { clicks: 40, impressions: 500, ctr: 0.08, position: 3 },
        },
        gscLoading: false,
        gscError: null,
      }],
      ['site_b', {
        gsc: {
          dates: [{ date: '2026-12-01', clicks: 20, impressions: 1000, ctr: 0.02, position: 6 }],
          prevDates: [{ date: '2026-11-01', clicks: 10, impressions: 500, ctr: 0.02, position: 7 }],
          period: { clicks: 20, impressions: 1000, ctr: 0.02, position: 6 },
          prevPeriod: { clicks: 10, impressions: 500, ctr: 0.02, position: 7 },
        },
        gscLoading: false,
        gscError: null,
      }],
    ])

    const rollup = aggregateFleetRollup([a, b], map, { compareEnabled: true })
    expect(rollup.current?.clicks).toBe(100)
    expect(rollup.current?.position).toBe(4)
    expect(aggregateFleetDailySeries([a, b], map, 'dates')).toHaveLength(1)

    const rows = sortFleetSiteRows(buildFleetSiteRows([b, a], map, { compareEnabled: true, fleetTotals: rollup.current, nowDate: '2026-12-10' }), 'clicks', 'desc')
    expect(rows.map(r => r.site.id)).toEqual(['site_a', 'site_b'])
    expect(rows[0]!.clicksSharePct).toBe(80)
    expect(rows[1]!.clicksSharePct).toBe(20)
  })

  it('merges queries, pages, and countries with Request Indexing Site links', () => {
    const a: FleetDimensionSiteInput = { id: 'site_a', gscdumpSiteId: 's_a', label: 'alpha.example.com', hostname: 'alpha.example.com' }
    const b: FleetDimensionSiteInput = { id: 'site_b', gscdumpSiteId: 's_b', label: 'beta.example.com', hostname: 'beta.example.com' }

    const queryPayloads = new Map<string, FleetDimensionSitePayload>([
      ['site_a', { status: 'ready', hasComparison: true, error: null, rows: [{ query: 'nuxt seo', clicks: 50, impressions: 1000, ctr: 0.05, position: 2 }] }],
    ])
    const pagePayloads = new Map<string, FleetDimensionSitePayload>([
      ['site_a', { status: 'ready', hasComparison: true, error: null, rows: [{ page: 'https://alpha.example.com/guide', clicks: 30, impressions: 600, ctr: 0.05, position: 3 }] }],
    ])
    const countryPayloads = new Map<string, FleetDimensionSitePayload>([
      ['site_a', { status: 'ready', hasComparison: true, error: null, rows: [{ country: 'usa', clicks: 40, impressions: 800, ctr: 0.05, position: 2, prevClicks: 30, prevImpressions: 600, prevPosition: 2.5 }] }],
      ['site_b', { status: 'ready', hasComparison: true, error: null, rows: [
        { country: 'usa', clicks: 20, impressions: 200, ctr: 0.1, position: 7, prevClicks: 10, prevImpressions: 100, prevPosition: 6 },
        // Prior-only contribution for a country that another Site still ranks in: must count toward prior total.
        { country: 'gbr', clicks: 0, impressions: 0, ctr: 0, position: 0, prevClicks: 25, prevImpressions: 500, prevPosition: 4 },
      ] }],
    ])
    countryPayloads.get('site_a')!.rows = [
      ...countryPayloads.get('site_a')!.rows,
      { country: 'gbr', clicks: 50, impressions: 1000, ctr: 0.05, position: 3, prevClicks: 25, prevImpressions: 500, prevPosition: 4 },
    ]

    expect(mergeFleetQueryRows([a], queryPayloads, { compareEnabled: true })[0]!.detailPath).toBe('/pro/dashboard/sites/site_a/search-console/queries/nuxt%20seo')
    expect(mergeFleetPageRows([a], pagePayloads, { compareEnabled: true })[0]!.detailPath).toBe('/pro/dashboard/sites/site_a/search-console/pages/https%3A%2F%2Falpha.example.com%2Fguide')
    const countries = aggregateFleetCountryRows([a, b], countryPayloads, { compareEnabled: true })
    const usa = countries.find(c => c.country === 'usa')!
    const gbr = countries.find(c => c.country === 'gbr')!
    expect(usa.current.clicks).toBe(60)
    expect(usa.current.position).toBe(3)
    expect(gbr.current.clicks).toBe(50)
    expect(gbr.previous?.clicks).toBe(50)
  })

  it('aligns trend comparisons to the exact requested window including 364-day YoY', () => {
    expect(resolveFleetTrendCompareAlignment(
      'previous',
      { start: '2026-11-12', end: '2026-12-09' },
      { start: '2026-10-15', end: '2026-11-11' },
    )).toEqual({ compareMode: 'previous', compareOffsetDays: 28 })

    expect(resolveFleetTrendCompareAlignment(
      'year',
      { start: '2026-11-12', end: '2026-12-09' },
      { start: '2025-11-13', end: '2025-12-10' },
    )).toEqual({ compareMode: 'previous', compareOffsetDays: 364 })

    expect(resolveFleetTrendCompareAlignment(
      'none',
      { start: '2026-11-12', end: '2026-12-09' },
      { start: '2026-10-15', end: '2026-11-11' },
    )).toEqual({ compareMode: 'none', compareOffsetDays: undefined })
  })

  it('matches calendar dates across a leap day when year comparison lengths differ', () => {
    const { compareMode, compareOffsetDays } = resolveFleetTrendCompareAlignment(
      'year',
      { start: '2024-02-01', end: '2024-03-31' },
      { start: '2023-02-01', end: '2023-03-31' },
    )

    expect(resolveCompareAligner(compareMode, compareOffsetDays ?? null)?.('2024-03-01')).toBe('2023-03-01')
  })

  it('sanitizes malformed period and compare mode query params back to defaults', () => {
    expect(sanitizeFleetPeriod('7d', '28d')).toBe('7d')
    expect(sanitizeFleetPeriod('custom:2026-11-01:2026-11-28', '28d')).toBe('custom:2026-11-01:2026-11-28')
    expect(sanitizeFleetPeriod('custom:2026-11-28:2026-11-01', '28d')).toBe('28d')
    expect(sanitizeFleetPeriod('custom:not-a-date:2026-11-28', '28d')).toBe('28d')
    expect(sanitizeFleetPeriod('bogus', '28d')).toBe('28d')

    expect(sanitizeFleetCompareMode('year', 'previous')).toBe('year')
    expect(sanitizeFleetCompareMode('none', 'previous')).toBe('none')
    expect(sanitizeFleetCompareMode('invalid', 'previous')).toBe('previous')
  })
})
