import { metricDeltaText } from '@nuxtseo/design-system/app/utils/metric-delta'
import { describe, expect, it } from 'vitest'
import { gscMetricDelta, gscRowDelta } from './gsc-delta'

describe('gscMetricDelta and gscRowDelta', () => {
  it('computes rank delta in positions where lower rank is up', () => {
    const up = gscRowDelta('position', { position: 3.4, prevPosition: 5.7, impressions: 1000, prevImpressions: 900 })
    expect(up).toEqual({ _tag: 'positions', value: 2.3, significant: true })
    expect(metricDeltaText(up)?.label).toBe('up 2.3')

    const down = gscRowDelta('position', { position: 8.5, prevPosition: 4.0, impressions: 500, prevImpressions: 400 })
    expect(down).toEqual({ _tag: 'positions', value: -4.5, significant: true })
    expect(metricDeltaText(down)?.label).toBe('down 4.5')
  })

  it('computes CTR delta in percentage points with a 100-impression floor', () => {
    const loud = gscMetricDelta('ctr', { ctr: 0.042, impressions: 1000 }, { ctr: 0.038, impressions: 1000 })
    expect(loud).toEqual({ _tag: 'points', value: 0.4, significant: true })
    expect(metricDeltaText(loud)?.label).toBe('+0.4 points')

    const quiet = gscMetricDelta('ctr', { ctr: 0.1, impressions: 25 }, { ctr: 0.05, impressions: 1000 })
    expect(quiet).toEqual({ _tag: 'points', value: 5, significant: false })
  })

  it('returns none when impressions are zero or position is below 1', () => {
    expect(gscMetricDelta('ctr', { ctr: 0, impressions: 0 }, { ctr: 0.04, impressions: 500 })).toEqual({ _tag: 'none' })
    expect(gscMetricDelta('position', { position: 0, impressions: 500 }, { position: 4.1, impressions: 500 })).toEqual({ _tag: 'none' })
  })
})
