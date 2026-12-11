import type { Ref } from 'vue'
import type { SiteFleetRow } from '~~/layers/core/app/types/data'
import type { ComparisonCoverage } from '../../shared/comparison-coverage'
import type { FleetDailyRow } from '../../shared/fleet-overview-read'
import type { FleetGscPeriodLike } from '../../shared/fleet-search-console'
import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import { dailyReportRequest } from '../../shared/analytics-requests'
import {
  FLEET_OVERVIEW_CONCURRENCY,
  isAbortError,
  readFleetErrorStatus,
  withFleetTransientRetry,
} from '../../shared/fleet-overview-read'
import { runWithConcurrency } from '../../shared/fleet-search-console-dimensions'
import { useGscInvalidationMap } from '../internal/composables/useGscInvalidation'
import { isFleetGscReadableSite } from '../utils/fleet-sites'
import { useFleetGscPeriod } from './useFleetGscPeriod'
import { useProGscdump } from './useProGscdump'

export interface FleetOverviewSiteEntry {
  gsc: {
    dates: readonly FleetDailyRow[]
    prevDates: readonly FleetDailyRow[] | null
    period: FleetGscPeriodLike
    prevPeriod: FleetGscPeriodLike | null
  } | null
  gscLoading: boolean
  gscError: unknown
  comparisonCoverage: ComparisonCoverage
  comparisonCoverageFailed: boolean
}

function summarizeDailyPeriod(rows: readonly FleetDailyRow[]): FleetGscPeriodLike {
  let clicks = 0
  let impressions = 0
  let weightedPos = 0
  let weightedImpr = 0
  for (const row of rows) {
    clicks += row.clicks
    impressions += row.impressions
    if (row.impressions > 0 && row.position >= 1) {
      weightedPos += row.position * row.impressions
      weightedImpr += row.impressions
    }
  }
  return {
    clicks,
    impressions,
    ctr: impressions > 0 ? clicks / impressions : 0,
    position: weightedImpr > 0 ? weightedPos / weightedImpr : 0,
  }
}

export function useFleetGscOverview(options: {
  scopedSites: Ref<readonly SiteFleetRow[] | null>
  maxConcurrency?: number
}) {
  const gscdump = useProGscdump()
  const invalidation = useGscInvalidationMap()
  const { period, compareMode, stableData, range, comparison } = useFleetGscPeriod({
    defaultPeriod: '28d',
    defaultCompareMode: 'previous',
  })

  const maxConcurrency = options.maxConcurrency ?? FLEET_OVERVIEW_CONCURRENCY
  const siteData = shallowRef<Map<string, FleetOverviewSiteEntry>>(new Map())

  let activeController: AbortController | null = null
  let runVersion = 0

  const readableSites = computed(() =>
    (options.scopedSites.value ?? []).filter(isFleetGscReadableSite),
  )

  function setEntry(siteId: string, entry: FleetOverviewSiteEntry) {
    const next = new Map(siteData.value)
    next.set(siteId, entry)
    siteData.value = next
  }

  async function fetchOneSite(
    site: SiteFleetRow,
    version: number,
    signal: AbortSignal,
  ): Promise<void> {
    if (signal.aborted || version !== runVersion || !site.gscdumpSiteId)
      return

    const engineId = site.gscdumpSiteId
    const current = { start: range.value.start, end: range.value.end }
    const previous = compareMode.value === 'none' ? null : comparison.value

    setEntry(site.siteId, {
      gsc: null,
      gscLoading: true,
      gscError: null,
      comparisonCoverage: previous ? { _tag: 'Unknown' } : { _tag: 'Disabled' },
      comparisonCoverageFailed: false,
    })

    let coverage: ComparisonCoverage = previous ? { _tag: 'Unknown' } : { _tag: 'Disabled' }
    let coverageFailed = false

    if (previous) {
      const covOutcome = await withFleetTransientRetry(
        () => gscdump.getSiteAnalyticsCoverage({
          params: { siteId: engineId },
          query: {
            searchType: 'web',
            startDate: current.start,
            endDate: current.end,
            comparisonStartDate: previous.start,
            comparisonEndDate: previous.end,
          },
        }, true, { signal })
          .then(data => ({ _tag: 'ok' as const, data }))
          .catch((error: unknown) => ({ _tag: 'err' as const, error })),
        { signal },
      )
      if (signal.aborted || version !== runVersion)
        return
      if (covOutcome._tag === 'ok') {
        coverage = !covOutcome.data.current.complete
          ? { _tag: 'Incomplete', window: 'current' }
          : !covOutcome.data.comparison?.complete
              ? { _tag: 'Incomplete', window: 'comparison' }
              : { _tag: 'Complete' }
      }
      else {
        if (isAbortError(covOutcome.error))
          return
        coverage = { _tag: 'Unavailable', reason: 'read-failed' }
        coverageFailed = true
      }
    }

    let effectivePrevious = coverage._tag === 'Complete' ? previous : null
    let detailOutcome = await withFleetTransientRetry(
      () => gscdump.queryAnalyticsReportDetail({
        params: { siteId: engineId },
        body: dailyReportRequest({ searchType: 'web', range: current, comparisonRange: effectivePrevious }),
      }, true, { signal })
        .then(data => ({ _tag: 'ok' as const, data }))
        .catch((error: unknown) => ({ _tag: 'err' as const, error })),
      { signal },
    )

    if (signal.aborted || version !== runVersion)
      return

    // A 409 comparison coverage refusal must not hide current-period traffic.
    if (detailOutcome._tag === 'err' && effectivePrevious && readFleetErrorStatus(detailOutcome.error) === 409) {
      coverage = { _tag: 'Incomplete', window: 'comparison' }
      effectivePrevious = null
      detailOutcome = await withFleetTransientRetry(
        () => gscdump.queryAnalyticsReportDetail({
          params: { siteId: engineId },
          body: dailyReportRequest({ searchType: 'web', range: current, comparisonRange: null }),
        }, true, { signal })
          .then(data => ({ _tag: 'ok' as const, data }))
          .catch((error: unknown) => ({ _tag: 'err' as const, error })),
        { signal },
      )
      if (signal.aborted || version !== runVersion)
        return
    }

    if (detailOutcome._tag === 'err') {
      if (isAbortError(detailOutcome.error))
        return
      setEntry(site.siteId, {
        gsc: null,
        gscLoading: false,
        gscError: detailOutcome.error,
        comparisonCoverage: coverage,
        comparisonCoverageFailed: coverageFailed,
      })
      return
    }

    const dates = detailOutcome.data.daily ?? []
    const prevDates = effectivePrevious ? (detailOutcome.data.previousDaily ?? null) : null
    setEntry(site.siteId, {
      gsc: {
        dates,
        prevDates,
        period: summarizeDailyPeriod(dates),
        prevPeriod: prevDates ? summarizeDailyPeriod(prevDates) : null,
      },
      gscLoading: false,
      gscError: null,
      comparisonCoverage: coverage,
      comparisonCoverageFailed: coverageFailed,
    })
  }

  async function runAll() {
    activeController?.abort()
    activeController = null

    const targets = readableSites.value
    if (!import.meta.client || !targets.length) {
      siteData.value = new Map()
      return
    }

    const version = ++runVersion
    const controller = new AbortController()
    activeController = controller

    const initial = new Map<string, FleetOverviewSiteEntry>()
    for (const site of targets) {
      initial.set(site.siteId, {
        gsc: null,
        gscLoading: true,
        gscError: null,
        comparisonCoverage: compareMode.value === 'none' ? { _tag: 'Disabled' } : { _tag: 'Unknown' },
        comparisonCoverageFailed: false,
      })
    }
    siteData.value = initial

    await runWithConcurrency(
      targets,
      maxConcurrency,
      site => fetchOneSite(site, version, controller.signal),
      controller.signal,
    )
  }

  async function retrySites(siteIds: readonly string[]) {
    if (!import.meta.client || !siteIds.length)
      return
    const idSet = new Set(siteIds)
    const targets = readableSites.value.filter(site => idSet.has(site.siteId))
    if (!targets.length)
      return
    const version = runVersion
    const controller = activeController ?? new AbortController()
    activeController = controller
    await runWithConcurrency(
      targets,
      maxConcurrency,
      site => fetchOneSite(site, version, controller.signal),
      controller.signal,
    )
  }

  watch(
    [
      () => readableSites.value.map(site => `${site.siteId}:${site.gscdumpSiteId ?? ''}`).join(','),
      () => range.value.start,
      () => range.value.end,
      compareMode,
      stableData,
    ],
    () => {
      void runAll()
    },
    { immediate: true },
  )

  watch(invalidation, (next, prev) => {
    const affectedIds = readableSites.value
      .filter((site) => {
        if (!site.gscdumpSiteId)
          return false
        return (next[site.gscdumpSiteId] ?? 0) !== (prev?.[site.gscdumpSiteId] ?? 0)
      })
      .map(site => site.siteId)
    if (affectedIds.length)
      void retrySites(affectedIds)
  })

  onScopeDispose(() => {
    activeController?.abort()
    activeController = null
  })

  return {
    period,
    compareMode,
    stableData,
    range,
    comparison,
    siteData,
    refreshSiteGsc: (siteId: string) => retrySites([siteId]),
    retrySiteGscBatch: retrySites,
    retryGscFetch: runAll,
  }
}
