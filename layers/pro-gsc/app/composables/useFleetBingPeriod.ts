import type { CompareMode, DateRangeResult, Period } from '@gscdump/sdk/period'
import type { Ref } from 'vue'
import type { BingFetchDateWindow } from '../../shared/fleet-bing'
import { compareRange, isCustomPeriod, periodToDateRange } from '@gscdump/sdk/period'
import { computed, ref } from 'vue'
import { resolveFleetBingFetchWindows } from '../../shared/fleet-bing'
import { useProUrlSyncedFilter } from './useProUrlSyncedFilter'

const DAY_MS = 86_400_000
const BING_FETCH_SPAN_DAYS = 365

function shiftIsoDays(isoDate: string, deltaDays: number): string {
  const ms = Date.parse(`${isoDate}T00:00:00Z`)
  if (!Number.isFinite(ms))
    return isoDate
  return new Date(ms + deltaDays * DAY_MS).toISOString().slice(0, 10)
}

export function useFleetBingPeriod(options: { anchorDate?: Ref<string | null> } = {}) {
  const period = useProUrlSyncedFilter<Period>('period', 'pro:fleet-bing-period', '28d')
  const compareMode = useProUrlSyncedFilter<CompareMode>('compare', 'pro:fleet-bing-compare', 'previous')
  const stableData = ref(false)

  const range = computed<DateRangeResult>(() => {
    const base = periodToDateRange(period.value, { stableData: false })
    const anchor = options.anchorDate?.value
    if (!anchor || isCustomPeriod(period.value))
      return base
    const start = shiftIsoDays(anchor, -(base.days - 1))
    const prevEnd = shiftIsoDays(start, -1)
    const prevStart = shiftIsoDays(prevEnd, -(base.days - 1))
    const yearEnd = shiftIsoDays(anchor, -365)
    const yearStart = shiftIsoDays(yearEnd, -(base.days - 1))
    return {
      ...base,
      start,
      end: anchor,
      prevStart,
      prevEnd,
      yearStart,
      yearEnd,
    }
  })

  const comparison = computed<{ start: string, end: string } | null>(() =>
    compareRange(range.value, compareMode.value),
  )

  const trafficFetchWindows = computed<BingFetchDateWindow[]>(() => {
    const today = new Date().toISOString().slice(0, 10)
    const endDate = options.anchorDate?.value ?? today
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
    range,
    comparison,
    trafficFetchWindows,
  }
}
