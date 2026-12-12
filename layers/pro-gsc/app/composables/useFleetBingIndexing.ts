import type { BingDataV1, BingSiteStateV1 } from '@gscdump/contracts/v1/http'
import type { Ref } from 'vue'
import type { SiteFleetRow } from '~~/layers/core/app/types/data'
import type { FleetBingCrawlPayload, FleetBingSiteInput } from '../../shared/fleet-bing'
import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import { BING_REPORTING_WINDOW_DAYS, bingReportingWindow } from '../../shared/bing-reporting-window'
import { isAbortError, withFleetTransientRetry } from '../../shared/fleet-overview-read'
import { runWithConcurrency } from '../../shared/fleet-search-console-dimensions'
import { toFleetBingSites } from '../utils/fleet-sites'
import { useProGscdump } from './useProGscdump'
import { useProBingIntegration } from './useProGscdump/useProGscdumpBing'

type QueryOutcome<T> = { _tag: 'ok', data: T } | { _tag: 'err', error: unknown }

function toOutcome<T>(promise: Promise<T>): Promise<QueryOutcome<T>> {
  return promise
    .then(data => ({ _tag: 'ok', data }) as const)
    .catch((error: unknown) => ({ _tag: 'err', error }) as const)
}

export function useFleetBingIndexing(options: {
  scopedSites: Ref<readonly SiteFleetRow[] | null>
  maxConcurrency?: number
}) {
  const gscdump = useProGscdump()
  const rawSites = computed(() => options.scopedSites.value ?? [])
  const bing = useProBingIntegration(rawSites)

  const maxConcurrency = options.maxConcurrency ?? 4
  const payloads = shallowRef<Map<string, FleetBingCrawlPayload>>(new Map())

  let activeController: AbortController | null = null
  let runVersion = 0

  const fleetSites = computed<FleetBingSiteInput[]>(() => toFleetBingSites(rawSites.value))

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

  function setSitePayload(siteId: string, entry: FleetBingCrawlPayload) {
    const next = new Map(payloads.value)
    next.set(siteId, entry)
    payloads.value = next
  }

  async function fetchOneSite(
    site: FleetBingSiteInput,
    version: number,
    signal: AbortSignal,
  ): Promise<void> {
    if (signal.aborted || version !== runVersion || !site.gscdumpSiteId)
      return

    const engineId = site.gscdumpSiteId
    const window = bingReportingWindow(new Date())
    setSitePayload(site.id, {
      status: 'loading',
      data: null,
      error: null,
    })

    const outcome = await withFleetTransientRetry(
      () => toOutcome(gscdump.getSiteBingData<BingDataV1>({
        params: { siteId: engineId },
        query: {
          dataset: 'crawl',
          startDate: window.startDate,
          endDate: window.endDate,
          limit: BING_REPORTING_WINDOW_DAYS,
          offset: 0,
        },
      }, true, { signal })),
      { signal },
    )

    if (signal.aborted || version !== runVersion)
      return

    if (outcome._tag === 'err') {
      if (isAbortError(outcome.error))
        return
      setSitePayload(site.id, {
        status: 'error',
        data: null,
        error: outcome.error,
      })
      return
    }

    if (outcome.data.dataset !== 'crawl') {
      setSitePayload(site.id, {
        status: 'error',
        data: null,
        error: new Error(`Unexpected Bing dataset: ${outcome.data.dataset}`),
      })
      return
    }

    setSitePayload(site.id, {
      status: 'ready',
      data: outcome.data,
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

    const initial = new Map<string, FleetBingCrawlPayload>()
    for (const site of targets) {
      initial.set(site.id, {
        status: 'loading',
        data: null,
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
    const targets = collectingSites.value.filter(site => idSet.has(site.id))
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

  function retrySite(siteId: string) {
    return retrySites([siteId])
  }

  function retryFailed() {
    const failedIds = collectingSites.value
      .filter(site => payloads.value.get(site.id)?.status === 'error')
      .map(site => site.id)
    return retrySites(failedIds)
  }

  watch(
    () => collectingSites.value.map(site => `${site.id}:${site.gscdumpSiteId ?? ''}`).join(','),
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
    bingStates,
    collectingSites,
    payloads,
    retrySite,
    retryFailed,
    refresh: runAll,
  }
}
