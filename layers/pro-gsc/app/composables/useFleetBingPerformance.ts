import type { BingDataV1, BingSiteStateV1 } from '@gscdump/contracts/v1/http'
import type { Ref } from 'vue'
import type { SiteFleetRow } from '~~/layers/core/app/types/data'
import type { BingFetchDateWindow, FleetBingSiteInput, FleetBingTrafficPayload } from '../../shared/fleet-bing'
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { resolveFleetBingAnchorDate } from '../../shared/fleet-bing'
import { isAbortError, withFleetTransientRetry } from '../../shared/fleet-overview-read'
import { runWithConcurrency } from '../../shared/fleet-search-console-dimensions'
import { toFleetBingSites } from '../utils/fleet-sites'
import { useFleetBingPeriod } from './useFleetBingPeriod'
import { useProGscdump } from './useProGscdump'
import { useProBingIntegration } from './useProGscdump/useProGscdumpBing'

type QueryOutcome<T> = { _tag: 'ok', data: T } | { _tag: 'err', error: unknown }

function toOutcome<T>(promise: Promise<T>): Promise<QueryOutcome<T>> {
  return promise
    .then(data => ({ _tag: 'ok', data }) as const)
    .catch((error: unknown) => ({ _tag: 'err', error }) as const)
}

function mergeTrafficRows(
  batches: readonly (readonly { date: string, clicks: number, impressions: number }[])[],
): { date: string, clicks: number, impressions: number }[] {
  const byDate = new Map<string, { date: string, clicks: number, impressions: number }>()
  for (const batch of batches) {
    for (const row of batch)
      byDate.set(row.date, row)
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date))
}

export function useFleetBingPerformance(options: {
  scopedSites: Ref<readonly SiteFleetRow[] | null>
  maxConcurrency?: number
}) {
  const gscdump = useProGscdump()
  const rawSites = computed(() => options.scopedSites.value ?? [])
  const bing = useProBingIntegration(rawSites)

  const maxConcurrency = options.maxConcurrency ?? 4
  const payloads = shallowRef<Map<string, FleetBingTrafficPayload>>(new Map())

  let activeController: AbortController | null = null
  let runVersion = 0

  const fleetSites = computed<FleetBingSiteInput[]>(() => toFleetBingSites(rawSites.value))

  /** Map app `siteId` -> BingSiteStateV1 (joining through each Site's `gscdumpSiteId`). */
  const bingStates = computed(() => {
    const byEngineId = new Map<string, BingSiteStateV1>()
    for (const entry of bing.fleetData.value?.sites ?? [])
      byEngineId.set(entry.siteId, entry.state)
    const map = new Map<string, BingSiteStateV1>()
    for (const site of fleetSites.value) {
      if (!site.gscdumpSiteId)
        continue
      const state = byEngineId.get(site.gscdumpSiteId)
      if (state)
        map.set(site.id, state)
    }
    return map
  })

  const collectingSites = computed(() =>
    fleetSites.value.filter(site => Boolean(site.gscdumpSiteId) && bingStates.value.get(site.id)?._tag === 'collecting'),
  )
  const collectingIds = computed(() => new Set(collectingSites.value.map(site => site.id)))

  const anchorDate = ref<string | null>(null)

  watch(
    () => collectingSites.value.map(site => site.id).join(','),
    (nextKey, prevKey) => {
      if (prevKey && nextKey !== prevKey)
        anchorDate.value = null
    },
  )

  watch(payloads, (nextPayloads) => {
    const resolved = resolveFleetBingAnchorDate(
      collectingSites.value,
      collectingIds.value,
      nextPayloads,
    )
    if (resolved && resolved !== anchorDate.value)
      anchorDate.value = resolved
  })

  const { period, compareMode, stableData, range, comparison, trafficFetchWindows } = useFleetBingPeriod({
    anchorDate,
  })

  function setSitePayload(siteId: string, entry: FleetBingTrafficPayload) {
    const next = new Map(payloads.value)
    next.set(siteId, entry)
    payloads.value = next
  }

  async function fetchOneSite(
    site: FleetBingSiteInput,
    windows: readonly BingFetchDateWindow[],
    version: number,
    signal: AbortSignal,
  ): Promise<void> {
    if (signal.aborted || version !== runVersion || !site.gscdumpSiteId)
      return

    const engineId = site.gscdumpSiteId
    setSitePayload(site.id, {
      status: 'loading',
      sync: null,
      rows: [],
      error: null,
    })

    const outcomes = await Promise.all(windows.map(win =>
      withFleetTransientRetry(
        () => toOutcome(gscdump.getSiteBingData<BingDataV1>({
          params: { siteId: engineId },
          query: {
            dataset: 'traffic',
            startDate: win.startDate,
            endDate: win.endDate,
            limit: 366,
            offset: 0,
          },
        }, true, { signal })),
        { signal },
      ),
    ))

    if (signal.aborted || version !== runVersion)
      return

    const readyResults: Extract<BingDataV1, { dataset: 'traffic' }>[] = []
    for (const outcome of outcomes) {
      if (outcome._tag === 'err') {
        if (isAbortError(outcome.error))
          return
        setSitePayload(site.id, {
          status: 'error',
          sync: null,
          rows: [],
          error: outcome.error,
        })
        return
      }
      if (outcome.data.dataset !== 'traffic') {
        setSitePayload(site.id, {
          status: 'error',
          sync: null,
          rows: [],
          error: new Error(`Unexpected Bing dataset: ${outcome.data.dataset}`),
        })
        return
      }
      readyResults.push(outcome.data)
    }

    setSitePayload(site.id, {
      status: 'ready',
      sync: readyResults[0]!.sync,
      rows: mergeTrafficRows(readyResults.map(result => result.rows)),
      error: null,
    })
  }

  async function runAll() {
    activeController?.abort()
    activeController = null

    const targets = collectingSites.value
    if (!import.meta.client || !targets.length) {
      payloads.value = new Map()
      return
    }

    const version = ++runVersion
    const controller = new AbortController()
    activeController = controller
    const windows = trafficFetchWindows.value

    const initial = new Map<string, FleetBingTrafficPayload>()
    for (const site of targets) {
      initial.set(site.id, {
        status: 'loading',
        sync: null,
        rows: [],
        error: null,
      })
    }
    payloads.value = initial

    await runWithConcurrency(
      targets,
      maxConcurrency,
      site => fetchOneSite(site, windows, version, controller.signal),
      controller.signal,
    )
  }

  async function retrySites(siteIds: readonly string[]) {
    if (!import.meta.client || !siteIds.length)
      return
    const idSet = new Set(siteIds)
    const targets = collectingSites.value.filter(site => idSet.has(site.id))
    if (!targets.length)
      return
    const version = runVersion
    const controller = activeController ?? new AbortController()
    activeController = controller
    const windows = trafficFetchWindows.value
    await runWithConcurrency(
      targets,
      maxConcurrency,
      site => fetchOneSite(site, windows, version, controller.signal),
      controller.signal,
    )
  }

  function retrySite(siteId: string) {
    return retrySites([siteId])
  }

  function retryFailed() {
    const failedIds = collectingSites.value
      .filter(site => payloads.value.get(site.id)?.status === 'error')
      .map(site => site.id)
    return retrySites(failedIds)
  }

  const fetchKey = computed(() =>
    trafficFetchWindows.value.map(win => `${win.startDate}:${win.endDate}`).join('|'),
  )

  watch(
    [
      () => collectingSites.value.map(site => `${site.id}:${site.gscdumpSiteId ?? ''}`).join(','),
      fetchKey,
    ],
    () => {
      void runAll()
    },
    { immediate: true },
  )

  onScopeDispose(() => {
    activeController?.abort()
    activeController = null
  })

  return {
    bing,
    fleetSites,
    period,
    compareMode,
    stableData,
    range,
    comparison,
    trafficFetchWindows,
    bingStates,
    collectingSites,
    collectingIds,
    payloads,
    retrySite,
    retryFailed,
    refresh: runAll,
  }
}
