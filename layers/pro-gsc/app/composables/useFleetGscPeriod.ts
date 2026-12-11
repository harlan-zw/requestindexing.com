import type { CompareMode, DateRangeResult, Period } from './useGscPeriod'
import { computed } from 'vue'
import { sanitizeFleetCompareMode, sanitizeFleetPeriod } from '../../shared/fleet-search-console'
import { DEFAULT_STABLE_DATA, resolveStableData } from '../../shared/gsc-filter-model'
import { compareRange, periodToDateRange } from './useGscPeriod'
import { useProFilterStore } from './useProFilterStore'
import { useProUrlSyncedFilter } from './useProUrlSyncedFilter'

export interface UseFleetGscPeriodOptions {
  defaultPeriod?: Period
  defaultCompareMode?: CompareMode
}

export function useFleetGscPeriod(options: UseFleetGscPeriodOptions = {}) {
  const defaultPeriod = options.defaultPeriod ?? '28d'
  const defaultCompareMode = options.defaultCompareMode ?? 'previous'

  const period = useProUrlSyncedFilter<Period>('period', 'pro:fleet-gsc-period', defaultPeriod, {
    sanitize: value => sanitizeFleetPeriod(value, defaultPeriod),
  })
  const compareMode = useProUrlSyncedFilter<CompareMode>('compare', 'pro:fleet-gsc-compare', defaultCompareMode, {
    sanitize: value => sanitizeFleetCompareMode(value, defaultCompareMode),
  })

  const store = useProFilterStore()
  const stableDataState = useState<boolean>('pro-filter:pro:fleet-stable-data', () => store.read('pro:stable-data', DEFAULT_STABLE_DATA))
  const stableData = computed({
    get: () => resolveStableData(stableDataState.value),
    set: (value: boolean) => { stableDataState.value = value },
  })
  watch(stableData, val => store.write('pro:stable-data', val))

  const range = computed<DateRangeResult>(() => periodToDateRange(period.value, stableData.value))
  const comparison = computed<{ start: string, end: string } | null>(() => compareRange(range.value, compareMode.value))

  return {
    period,
    compareMode,
    stableData,
    range,
    comparison,
  }
}
