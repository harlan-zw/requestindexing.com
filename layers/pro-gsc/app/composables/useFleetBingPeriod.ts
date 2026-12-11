import type { CompareMode, DateRangeResult, Period } from '@gscdump/sdk/period'
import type { Ref } from 'vue'
import type { BingFetchDateWindow } from '../../shared/fleet-bing'
import { compareRange } from '@gscdump/sdk/period'
import { computed, ref, watch } from 'vue'
import { resolveFleetBingDateRange, resolveFleetBingFetchWindows } from '../../shared/fleet-bing'
import { sanitizeFleetCompareMode, sanitizeFleetPeriod } from '../../shared/fleet-search-console'
import { useProUrlSyncedFilter } from './useProUrlSyncedFilter'

const DAY_MS = 86_400_000
const BING_FETCH_SPAN_DAYS = 365

function shiftIsoDays(isoDate: string, deltaDays: number): string {
  const ms = Date.parse(`${isoDate}T00:00:00Z`)
  if (!Number.isFinite(ms))
    return isoDate
  return new Date(ms + deltaDays * DAY_MS).toISOString().slice(0, 10)
}

interface SharedBingAnchorState {
  cohortKey: string
  date: string | null
}

export function useFleetBingPeriod(options: {
  anchorDate?: Ref<string | null>
  cohortKey?: Ref<string>
} = {}) {
  const period = useProUrlSyncedFilter<Period>('period', 'pro:fleet-bing-period', '28d', {
    sanitize: value => sanitizeFleetPeriod(value, '28d'),
  })
  const compareMode = useProUrlSyncedFilter<CompareMode>('compare', 'pro:fleet-bing-compare', 'previous', {
    sanitize: value => sanitizeFleetCompareMode(value, 'previous'),
  })
  const stableData = ref(false)

  // Shared across Performance, Queries, and Pages so all three tabs keep one provider date anchor.
  const sharedAnchor = useState<SharedBingAnchorState>('pro:fleet-bing-anchor', () => ({
    cohortKey: '',
    date: null,
  }))

  if (options.cohortKey) {
    watch(options.cohortKey, (nextKey) => {
      if (nextKey && sharedAnchor.value.cohortKey && sharedAnchor.value.cohortKey !== nextKey)
        sharedAnchor.value = { cohortKey: nextKey, date: null }
    }, { immediate: true })
  }

  const resolvedAnchorDate = computed<string | null>(() => {
    if (options.anchorDate)
      return options.anchorDate.value
    const key = options.cohortKey?.value ?? ''
    if (key && sharedAnchor.value.cohortKey && sharedAnchor.value.cohortKey !== key)
      return null
    return sharedAnchor.value.date
  })

  function setAnchorDate(date: string | null) {
    const key = options.cohortKey?.value ?? sharedAnchor.value.cohortKey
    if (sharedAnchor.value.cohortKey === key && sharedAnchor.value.date === date)
      return
    sharedAnchor.value = { cohortKey: key, date }
  }

  const range = computed<DateRangeResult>(() =>
    resolveFleetBingDateRange(period.value, resolvedAnchorDate.value),
  )

  const comparison = computed<{ start: string, end: string } | null>(() =>
    compareRange(range.value, compareMode.value),
  )

  const trafficFetchWindows = computed<BingFetchDateWindow[]>(() => {
    const today = new Date().toISOString().slice(0, 10)
    const endDate = resolvedAnchorDate.value ?? today
    const anchor: BingFetchDateWindow = {
      startDate: shiftIsoDays(endDate, -BING_FETCH_SPAN_DAYS),
      endDate,
    }
    return resolveFleetBingFetchWindows(
      { start: range.value.start, end: range.value.end },
      compareMode.value === 'none' ? null : comparison.value,
      anchor,
    )
  })

  return {
    period,
    compareMode,
    stableData,
    anchorDate: resolvedAnchorDate,
    setAnchorDate,
    range,
    comparison,
    trafficFetchWindows,
  }
}
