import type { BingDataTotalsV1, BingSiteStateV1 } from '@gscdump/contracts/v1/http'
import type { Ref } from 'vue'
import type { SiteFleetRow } from '~~/layers/core/app/types/data'
import type {
  FleetBingDimensionKind,
  FleetBingDimensionPayload,
  FleetBingSiteInput,
} from '../../shared/fleet-bing'
import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import { resolveFleetBingAnchorDate, summarizeFleetBingDimensionStatus } from '../../shared/fleet-bing'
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

export function useFleetBingDimensions(options: {
  kind: FleetBingDimensionKind
  scopedSites: Ref<readonly SiteFleetRow[] | null>
  limitPerSite?: number
  maxConcurrency?: number
}) {
  const gscdump = useProGscdump()
  const rawSites = computed(() => options.scopedSites.value ?? [])
  const bing = useProBingIntegration(rawSites)

  const limitPerSite = options.limitPerSite ?? 50
  const maxConcurrency = options.maxConcurrency ?? 4
  const payloads = shallowRef<Map<string, FleetBingDimensionPayload>>(new Map())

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
  const collectingIds = computed(() => new Set(collectingSites.value.map(site => site.id)))
  const cohortKey = computed(() => collectingSites.value.map(site => site.id).join(','))

  const { period, compareMode, stableData, anchorDate, setAnchorDate, range } = useFleetBingPeriod({
    cohortKey,
  })

  watch(payloads, (nextPayloads) => {
    const resolved = resolveFleetBingAnchorDate(
      collectingSites.value,
      collectingIds.value,
      nextPayloads,
    )
    if (resolved && resolved !== anchorDate.value)
      setAnchorDate(resolved)
  })

  function setSitePayload(siteId: string, entry: FleetBingDimensionPayload) {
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
    setSitePayload(site.id, {
      status: 'loading',
      sync: null,
      rows: [],
      error: null,
    })

    const outcome = await withFleetTransientRetry(
      () => toOutcome(gscdump.getSiteBingDataTotals<BingDataTotalsV1>({
        params: { siteId: engineId },
        query: {
          dataset: options.kind,
          startDate: range.value.start,
          endDate: range.value.end,
          limit: limitPerSite,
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
        sync: null,
        rows: [],
        error: outcome.error,
      })
      return
    }

    const result = outcome.data
    if (result.dataset !== options.kind) {
      setSitePayload(site.id, {
        status: 'error',
        sync: null,
        rows: [],
        error: new Error(`Unexpected Bing dataset: ${result.dataset}`),
      })
      return
    }

    setSitePayload(site.id, {
      status: 'ready',
      sync: result.sync,
      rows: result.rows,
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

    const initial = new Map<string, FleetBingDimensionPayload>()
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
      site => fetchOneSite(site, version, controller.signal),
      controller.signal,
    )
  }

  async function retryFailed() {
    if (!import.meta.client)
      return
    const targets = collectingSites.value.filter(site => payloads.value.get(site.id)?.status === 'error')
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
      () => collectingSites.value.map(site => `${site.id}:${site.gscdumpSiteId ?? ''}`).join(','),
      () => range.value.start,
      () => range.value.end,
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

  const status = computed(() => summarizeFleetBingDimensionStatus(
    fleetSites.value,
    collectingSites.value,
    payloads.value,
  ))

  return {
    bing,
    fleetSites,
    period,
    compareMode,
    stableData,
    range,
    collectingSites,
    payloads,
    status,
    retryAll: runAll,
    retryFailed,
  }
}
