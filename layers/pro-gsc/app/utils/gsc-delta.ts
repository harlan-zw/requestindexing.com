import type { MetricDelta } from '@nuxtseo/design-system/app/utils/metric-delta'
import { resolveMetricDelta } from '@nuxtseo/design-system/app/utils/metric-delta'

export type GscDeltaMetric = 'clicks' | 'impressions' | 'ctr' | 'position'

export const GSC_RATE_RANK_IMPRESSION_FLOOR = 100

export interface GscDeltaTotals {
  clicks?: number | null
  impressions?: number | null
  ctr?: number | null
  position?: number | null
}

export interface GscDeltaRow extends GscDeltaTotals {
  prevClicks?: number | null
  prevImpressions?: number | null
  prevCtr?: number | null
  prevPosition?: number | null
}

/**
 * Unit-honest comparison delta for a Search Console metric:
 * - clicks / impressions: percent (`+12%`)
 * - ctr (0..1 fraction): percentage points (`+0.4 points`), floor 100 impressions
 * - position (1-based rank): places (`up 1.4` / `down 2.1`), floor 100 impressions
 */
export function gscMetricDelta(
  metric: GscDeltaMetric,
  current: GscDeltaTotals | null | undefined,
  previous: GscDeltaTotals | null | undefined,
): MetricDelta {
  if (!current || !previous)
    return { _tag: 'none' }

  if (metric === 'clicks' || metric === 'impressions') {
    return resolveMetricDelta({
      kind: 'count',
      current: current[metric] ?? null,
      previous: previous[metric] ?? null,
    })
  }

  const curImpr = current.impressions
  const prevImpr = previous.impressions
  if ((curImpr != null && curImpr <= 0) || (prevImpr != null && prevImpr <= 0))
    return { _tag: 'none' }

  const volume = curImpr != null && prevImpr != null
    ? Math.min(curImpr, prevImpr)
    : curImpr ?? prevImpr ?? undefined

  if (metric === 'ctr') {
    return resolveMetricDelta({
      kind: 'rate',
      current: current.ctr ?? null,
      previous: previous.ctr ?? null,
      volume,
      floor: GSC_RATE_RANK_IMPRESSION_FLOOR,
    })
  }

  return resolveMetricDelta({
    kind: 'rank',
    current: current.position ?? null,
    previous: previous.position ?? null,
    volume,
    floor: GSC_RATE_RANK_IMPRESSION_FLOOR,
  })
}

/** Resolve a unit-honest delta from a row carrying `prev*` comparison fields. */
export function gscRowDelta(metric: GscDeltaMetric, row: GscDeltaRow): MetricDelta {
  return gscMetricDelta(
    metric,
    { clicks: row.clicks, impressions: row.impressions, ctr: row.ctr, position: row.position },
    { clicks: row.prevClicks, impressions: row.prevImpressions, ctr: row.prevCtr, position: row.prevPosition },
  )
}
