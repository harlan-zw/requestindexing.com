import type { Ref } from 'vue'
import type { SiteFleetRow } from '~~/layers/core/app/types/data'
import type { ComparisonCoverage } from '../../shared/comparison-coverage'
import type {
  FleetDimensionRawRow,
  FleetDimensionSitePayload,
} from '../../shared/fleet-search-console-dimensions'
import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import { breakdownRequest } from '../../shared/analytics-requests'
import { resolveCohortComparisonCoverage } from '../../shared/comparison-coverage'
import { isAbortError, readFleetErrorStatus, withFleetTransientRetry } from '../../shared/fleet-overview-read'
import { runWithConcurrency, summarizeFleetDimensionStatus } from '../../shared/fleet-search-console-dimensions'
import { useGscInvalidationMap } from '../internal/composables/useGscInvalidation'
import { isFleetGscReadableSite, toFleetDimensionSites } from '../utils/fleet-sites'
import { useFleetGscPeriod } from './useFleetGscPeriod'
import { useProGscdump } from './useProGscdump'

export type FleetBreakdownDimension = 'queryCanonical' | 'page' | 'country'

interface SiteCoverageState {
  coverage: ComparisonCoverage
  failed: boolean
}

export function useFleetDimensionRollup(options: {
  dimension: FleetBreakdownDimension
  scopedSites: Ref<readonly SiteFleetRow[] | null>
  limitPerSite?: number
  maxConcurrency?: number
}) {
  const gscdump = useProGscdump()
  const invalidation = useGscInvalidationMap()
  const { period, compareMode, stableData, range, comparison } = useFleetGscPeriod({
    defaultPeriod: '28d',
    defaultCompareMode: 'previous',
  })

  const limitPerSite = options.limitPerSite ?? (options.dimension === 'country' ? 300 : 50)
  const maxConcurrency = options.maxConcurrency ?? 4

  const payloads = shallowRef<Map<string, FleetDimensionSitePayload>>(new Map())
  const coverageMap = shallowRef<Map<string, SiteCoverageState>>(new Map())

  let activeController: AbortController | null = null
  let runVersion = 0
  const siteVersions = new Map<string, number>()
  const siteControllers = new Map<string, AbortController>()

  const readableSites = computed(() =>
    (options.scopedSites.value ?? []).filter(isFleetGscReadableSite),
  )
  const dimensionSites = computed(() => toFleetDimensionSites(readableSites.value))

  function setSitePayload(siteId: string, entry: FleetDimensionSitePayload) {
    const next = new Map(payloads.value)
    next.set(siteId, entry)
    payloads.value = next
  }

  function setSiteCoverage(siteId: string, state: SiteCoverageState) {
    const next = new Map(coverageMap.value)
    next.set(siteId, state)
    coverageMap.value = next
  }

  function abortAllSites() {
    for (const controller of siteControllers.values())
      controller.abort()
    siteControllers.clear()
  }

  async function fetchOneSite(
    site: SiteFleetRow,
    version: number,
    parentSignal: AbortSignal,
  ): Promise<void> {
    if (parentSignal.aborted || version !== runVersion || !site.gscdumpSiteId)
      return

    siteControllers.get(site.siteId)?.abort()
    const siteController = new AbortController()
    siteControllers.set(site.siteId, siteController)
    const siteVersion = (siteVersions.get(site.siteId) ?? 0) + 1
    siteVersions.set(site.siteId, siteVersion)

    const onParentAbort = () => siteController.abort()
    parentSignal.addEventListener('abort', onParentAbort, { once: true })
    const signal = siteController.signal
    const isCurrent = () => !signal.aborted && version === runVersion && siteVersions.get(site.siteId) === siteVersion

    try {
      const engineId = site.gscdumpSiteId
      const currentWindow = { start: range.value.start, end: range.value.end }
      const compareWindow = compareMode.value === 'none' ? null : comparison.value

      setSitePayload(site.siteId, {
        status: 'loading',
        rows: [],
        hasComparison: false,
        error: null,
      })
      setSiteCoverage(site.siteId, {
        coverage: compareWindow ? { _tag: 'Unknown' } : { _tag: 'Disabled' },
        failed: false,
      })

      let coverage: ComparisonCoverage = compareWindow ? { _tag: 'Unknown' } : { _tag: 'Disabled' }
      let coverageFailed = false

      if (compareWindow) {
        const covOutcome = await withFleetTransientRetry(
          () => gscdump.getSiteAnalyticsCoverage({
            params: { siteId: engineId },
            query: {
              searchType: 'web',
              startDate: currentWindow.start,
              endDate: currentWindow.end,
              comparisonStartDate: compareWindow.start,
              comparisonEndDate: compareWindow.end,
            },
          }, true, { signal })
            .then(data => ({ _tag: 'ok' as const, data }))
            .catch((error: unknown) => ({ _tag: 'err' as const, error })),
          { signal },
        )
        if (!isCurrent())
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
        setSiteCoverage(site.siteId, { coverage, failed: coverageFailed })
      }

      let effectiveComparison = coverage._tag === 'Complete' ? compareWindow : null
      const fetchDimensionRows = async (comparisonRange: { start: string, end: string } | null) => {
        const collected: FleetDimensionRawRow[] = []
        const maxPages = options.dimension === 'country' ? 4 : 1
        for (let pageIndex = 0; pageIndex < maxPages; pageIndex++) {
          const startRow = pageIndex * limitPerSite
          const pageOutcome = await withFleetTransientRetry(
            () => gscdump.queryAnalyticsReport({
              params: { siteId: engineId },
              body: breakdownRequest({
                searchType: 'web',
                dimension: options.dimension,
                range: currentWindow,
                comparisonRange,
                orderBy: { column: 'clicks', dir: 'desc' },
                rowLimit: limitPerSite,
                ...(startRow > 0 ? { startRow } : {}),
              }),
            }, true, { signal })
              .then(data => ({ _tag: 'ok' as const, data }))
              .catch((error: unknown) => ({ _tag: 'err' as const, error })),
            { signal },
          )
          if (pageOutcome._tag === 'err')
            return pageOutcome
          const batch = (pageOutcome.data.rows ?? []) as FleetDimensionRawRow[]
          collected.push(...batch)
          if (batch.length < limitPerSite)
            break
        }
        return { _tag: 'ok' as const, rows: collected }
      }

      let reportOutcome = await fetchDimensionRows(effectiveComparison)

      if (!isCurrent())
        return

      // A 409 comparison coverage refusal must not hide current-period rows.
      if (reportOutcome._tag === 'err' && effectiveComparison && readFleetErrorStatus(reportOutcome.error) === 409) {
        coverage = { _tag: 'Incomplete', window: 'comparison' }
        setSiteCoverage(site.siteId, { coverage, failed: false })
        effectiveComparison = null
        reportOutcome = await fetchDimensionRows(null)
        if (!isCurrent())
          return
      }

      if (reportOutcome._tag === 'err') {
        if (isAbortError(reportOutcome.error))
          return
        setSitePayload(site.siteId, {
          status: 'error',
          rows: [],
          hasComparison: false,
          error: reportOutcome.error,
        })
        return
      }

      setSitePayload(site.siteId, {
        status: 'ready',
        rows: reportOutcome.rows,
        hasComparison: coverage._tag === 'Complete' && effectiveComparison !== null,
        error: null,
      })
    }
    finally {
      parentSignal.removeEventListener('abort', onParentAbort)
      if (siteControllers.get(site.siteId) === siteController)
        siteControllers.delete(site.siteId)
    }
  }

  async function runAll() {
    abortAllSites()
    activeController?.abort()
    activeController = null

    const targets = readableSites.value
    if (!import.meta.client || !targets.length) {
      payloads.value = new Map()
      coverageMap.value = new Map()
      return
    }

    const version = ++runVersion
    siteVersions.clear()
    const controller = new AbortController()
    activeController = controller

    const initial = new Map<string, FleetDimensionSitePayload>()
    for (const site of targets) {
      initial.set(site.siteId, {
        status: 'loading',
        rows: [],
        hasComparison: false,
        error: null,
      })
    }
    payloads.value = initial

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

  async function retryFailed() {
    if (!import.meta.client)
      return
    const failedIds = readableSites.value
      .filter(site =>
        payloads.value.get(site.siteId)?.status === 'error'
        || (compareMode.value !== 'none' && coverageMap.value.get(site.siteId)?.failed === true),
      )
      .map(site => site.siteId)
    return retrySites(failedIds)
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
    abortAllSites()
    activeController?.abort()
    activeController = null
  })

  const status = computed(() => summarizeFleetDimensionStatus(
    dimensionSites.value,
    payloads.value,
    { compareEnabled: compareMode.value !== 'none' },
  ))

  const cohortComparisonCoverage = computed<ComparisonCoverage>(() => {
    const states = readableSites.value.map(site => coverageMap.value.get(site.siteId)?.coverage)
    return resolveCohortComparisonCoverage(states, compareMode.value !== 'none')
  })

  return {
    period,
    compareMode,
    stableData,
    range,
    comparison,
    dimensionSites,
    payloads,
    status,
    cohortComparisonCoverage,
    retryAll: runAll,
    retryFailed,
  }
}
