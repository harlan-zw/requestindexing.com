export { resolveCompareAligner } from '@nuxtseo/pro-search/shared/compare-align'

const DAY_MS = 86_400_000

export function toUtcDay(s: string): number {
  const [y = 0, m = 1, d = 1] = s.split('-').map(Number)
  return Date.UTC(y, m - 1, d)
}

export function fromUtcDay(ms: number): string {
  const dt = new Date(ms)
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`
}

/** Maps a current ISO date (`YYYY-MM-DD`) to its compare-period counterpart. */
export type CompareAligner = (currentDate: string) => string

/**
 * Fallback offset when no window definition is available: anchor on the most
 * recent day of each series (most likely populated; `stableData` lands the end
 * on a complete day). Less robust than the window-derived offset — a compare
 * window whose last day has no rows skews it — so prefer `computeCompareOffsetDays`.
 */
export function anchorOffsetDays(current: { date: string }[], prev: { date: string }[]): number | null {
  const lastCur = current.at(-1)
  const lastPrev = prev.at(-1)
  if (!lastCur || !lastPrev)
    return null
  return Math.round((toUtcDay(lastCur.date) - toUtcDay(lastPrev.date)) / DAY_MS)
}

/**
 * Merge prev rows onto current rows by date, using `aligner` to find each
 * current day's counterpart. A current day with no matching prev row is left
 * un-paired (the overlay simply has no point there — correct for gaps).
 */
export function alignPrev<C extends { date: string }, P extends { date: string }>(
  current: C[],
  prev: P[] | null | undefined,
  aligner: CompareAligner | null,
): Array<C & { prev?: P }> {
  if (!current.length)
    return []
  if (!prev?.length || !aligner)
    return current.slice()
  const byDate = new Map<string, P>()
  for (const row of prev) byDate.set(row.date, row)
  return current.map((row) => {
    const match = byDate.get(aligner(row.date))
    return match ? { ...row, prev: match } : row
  })
}

interface CalendarChartRow {
  date: string
  clicks: number
  impressions: number
  position: number | null
  ctr: number
}

/** Keep elapsed reporting days without inventing observations. */
export function calendarChartRows(rows: readonly CalendarChartRow[], dateRange?: { start: string, end: string }): CalendarChartRow[] {
  if (!rows.length)
    return []
  const byDate = new Map(rows.map(row => [row.date, row]))
  const dates = [...byDate.keys()].sort()
  const start = toUtcDay(dateRange?.start ?? dates[0]!)
  const end = toUtcDay(dateRange?.end ?? dates.at(-1)!)
  const days = Math.round((end - start) / DAY_MS) + 1
  return Array.from({ length: days }, (_, index) => {
    const date = fromUtcDay(start + index * DAY_MS)
    return byDate.get(date) ?? { date, clicks: Number.NaN, impressions: Number.NaN, position: Number.NaN, ctr: Number.NaN }
  })
}

/** Scatter accessors receive a series index, so identify isolated days by date. */
export function isolatedChartValue<T extends { date: string }>(rows: readonly T[], value: (row: T) => number): (row: T) => number {
  const values = rows.map(value)
  const dates = new Set(rows.flatMap((row, index) => Number.isFinite(values[index])
    && !Number.isFinite(values[index - 1]) && !Number.isFinite(values[index + 1])
    ? [row.date]
    : []))
  return row => dates.has(row.date) ? value(row) : Number.NaN
}
