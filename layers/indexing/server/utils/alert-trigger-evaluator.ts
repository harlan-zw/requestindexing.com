import type { SitemapCountPoint } from '@gscdump/sdk/indexing'
import type { AlertNoticeEvidenceItem, IndexingAlertPresetId } from '../../shared/alert-triggers'
import { classifyCurrentSitemapDrop } from '@gscdump/sdk/indexing'
import {
  DEFAULT_INDEXED_DROP_PERCENT,
  DEFAULT_INDEXED_FLOOR,
  DEFAULT_INDEXED_MIN_PREVIOUS,
  NEW_INDEXING_ISSUE_THRESHOLD,
} from '../../shared/alert-triggers'

export interface IndexingBucketReading {
  label: string
  /** Standing total for this bucket. */
  count: number
  /** Pages this bucket gained since the previous check. */
  newCount: number
  severity: 'error' | 'warning' | 'info'
}

export interface IndexingIssueReading extends IndexingBucketReading {
  type: string
}

export interface IndexingAlertTriggerInput {
  presetId: IndexingAlertPresetId
  params?: Record<string, unknown>
}

export interface IndexingAlertEvaluationContext {
  sourceKey?: string
  indexedPages?: { current: number, previous: number }
  indexingIssues?: IndexingIssueReading[]
  /** Umbrella "Not indexed" bucket. Read beside specific reasons, never added to them. */
  notIndexed?: IndexingBucketReading
  sitemapHistory?: readonly SitemapCountPoint[]
}

export interface IndexingAlertEvaluation {
  shouldFire: boolean
  reason: string
  finding?: string
  evidence?: AlertNoticeEvidenceItem[]
  evidenceTotal?: number
  eventKey?: string
  clearsIncident?: boolean
  headlineIssueType?: string
  newExclusionCount?: number
}

const INDEXING_UMBRELLA_REASON = 'not_indexed'

function numericParam(params: Record<string, unknown> | undefined, key: string, fallback: number): number {
  const value = params?.[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function eventKey(presetId: IndexingAlertPresetId, ctx: IndexingAlertEvaluationContext, suffix: string): string {
  return `${presetId}:${ctx.sourceKey ?? 'site'}:${suffix}`
}

function formatCount(n: number): string {
  return n.toLocaleString('en-US')
}

function listLabels(labels: readonly string[]): string {
  if (labels.length <= 1)
    return labels[0] ?? ''
  if (labels.length === 2)
    return `${labels[0]} and ${labels[1]}`
  return `${labels.slice(0, -1).join(', ')}, and ${labels.at(-1)}`
}

/**
 * Total newly excluded pages across error buckets.
 * Never sums the umbrella bucket with specific exclusion reasons, because the
 * umbrella already contains them.
 */
export function newlyExcludedPageCount(
  issues: readonly IndexingIssueReading[] | undefined,
  notIndexed: IndexingBucketReading | undefined,
): number {
  const reasonSum = (issues ?? [])
    .filter(issue => issue.type !== INDEXING_UMBRELLA_REASON && issue.severity === 'error' && issue.newCount > 0)
    .reduce((sum, issue) => sum + issue.newCount, 0)
  const umbrellaCount = notIndexed && notIndexed.severity === 'error' && notIndexed.newCount > 0
    ? notIndexed.newCount
    : 0
  return Math.max(reasonSum, umbrellaCount)
}

export function evaluateIndexingAlertTrigger(
  trigger: IndexingAlertTriggerInput,
  ctx: IndexingAlertEvaluationContext,
): IndexingAlertEvaluation {
  switch (trigger.presetId) {
    case 'monthly-recap':
      return {
        shouldFire: true,
        reason: 'Your monthly indexing summary is ready.',
        eventKey: eventKey(trigger.presetId, ctx, 'cadence'),
      }

    case 'indexed-pages-drop': {
      const indexed = ctx.indexedPages
      if (!indexed) {
        return {
          shouldFire: false,
          reason: 'No indexed URL count reading available.',
        }
      }

      const comparator = trigger.params?.comparator === 'below' ? 'below' : 'relative_drop'
      if (comparator === 'below') {
        const floor = numericParam(trigger.params, 'threshold', DEFAULT_INDEXED_FLOOR)
        const shouldFire = indexed.current < floor
        return {
          shouldFire,
          reason: `Recorded indexed count is ${formatCount(indexed.current)}, below your floor of ${formatCount(floor)}.`,
          evidence: shouldFire
            ? [{
                label: 'Recorded indexed count',
                value: `${formatCount(indexed.current)} URLs`,
                secondary: `Previous reading: ${formatCount(indexed.previous)} URLs (floor: ${formatCount(floor)})`,
                tone: 'critical',
              }]
            : undefined,
          eventKey: shouldFire ? eventKey(trigger.presetId, ctx, `below:${floor}`) : undefined,
          clearsIncident: !shouldFire,
        }
      }

      const dropPercent = numericParam(trigger.params, 'dropPercent', DEFAULT_INDEXED_DROP_PERCENT)
      const minPrevious = numericParam(trigger.params, 'minPreviousIndexed', DEFAULT_INDEXED_MIN_PREVIOUS)
      const hasBaseline = indexed.previous >= minPrevious
      const drop = indexed.previous > 0 ? Math.max(0, (indexed.previous - indexed.current) / indexed.previous) : 0
      const shouldFire = hasBaseline && drop >= dropPercent
      // Hysteresis: clear an open incident once the drop recovers below half the threshold,
      // or when the baseline is no longer above the materiality floor.
      const clearsIncident = !hasBaseline || drop < dropPercent * 0.5
      const band = Math.min(4, Math.max(1, Math.floor(drop / Math.max(dropPercent, 0.05))))
      return {
        shouldFire,
        reason: `Indexed URLs dropped ${Math.round(drop * 100)}%, from ${formatCount(indexed.previous)} to ${formatCount(indexed.current)}.`,
        evidence: shouldFire
          ? [{
              label: 'Indexed URLs',
              value: `${formatCount(indexed.current)} URLs`,
              secondary: `Down from ${formatCount(indexed.previous)} (-${formatCount(indexed.previous - indexed.current)} URLs)`,
              tone: 'critical',
            }]
          : undefined,
        eventKey: shouldFire ? eventKey(trigger.presetId, ctx, `band${band}`) : undefined,
        clearsIncident,
      }
    }

    case 'new-indexing-issues': {
      const threshold = numericParam(trigger.params, 'threshold', NEW_INDEXING_ISSUE_THRESHOLD)
      const specificIssues = (ctx.indexingIssues ?? []).filter(issue => issue.type !== INDEXING_UMBRELLA_REASON)
      const newlyExcluded = newlyExcludedPageCount(specificIssues, ctx.notIndexed)

      const qualifies = (bucket: IndexingBucketReading) => bucket.severity === 'error' && bucket.newCount >= threshold
      const reasonLead = specificIssues
        .filter(qualifies)
        .sort((a, b) => b.newCount - a.newCount)[0]
      const umbrella = ctx.notIndexed && qualifies(ctx.notIndexed) ? ctx.notIndexed : undefined
      const headline = umbrella && umbrella.newCount >= (reasonLead?.newCount ?? 0)
        ? { _tag: 'umbrella' as const, bucket: umbrella }
        : reasonLead
          ? { _tag: 'reason' as const, issue: reasonLead }
          : undefined

      const shouldFire = newlyExcluded >= threshold || Boolean(headline)
      const count = headline
        ? (headline._tag === 'umbrella' ? headline.bucket.newCount : headline.issue.newCount)
        : newlyExcluded
      const pageNoun = count === 1 ? 'page' : 'pages'
      const headlineIssueType = headline
        ? (headline._tag === 'umbrella' ? INDEXING_UMBRELLA_REASON : headline.issue.type)
        : undefined

      const reason = headline?._tag === 'umbrella'
        ? `${formatCount(count)} new ${pageNoun} not indexed (${formatCount(headline.bucket.count)} not indexed for any reason).`
        : headline
          ? `${headline.issue.label} affects ${formatCount(count)} new ${pageNoun} (${formatCount(headline.issue.count)} total).`
          : `${formatCount(newlyExcluded)} newly excluded ${pageNoun} found.`

      const gainedErrors = specificIssues
        .filter(issue => issue.severity === 'error' && issue.newCount > 0)
        .sort((a, b) => b.newCount - a.newCount)
      const otherMoved = specificIssues.filter(issue => issue.severity !== 'error' && issue.newCount > 0).length
      const tail = otherMoved > 0
        ? ` ${otherMoved} other exclusion ${otherMoved === 1 ? 'reason' : 'reasons'} also gained pages.`
        : ''

      let finding: string | undefined
      if (gainedErrors.length > 1) {
        const topGain = gainedErrors[0]!.newCount
        const tied = gainedErrors.filter(issue => issue.newCount === topGain)
        const lead = tied.length > 1
          ? `${listLabels(tied.map(issue => issue.label))} gained ${formatCount(topGain)} each`
          : `most under "${gainedErrors[0]!.label}" (${formatCount(topGain)})`
        finding = `${gainedErrors.length} exclusion reasons gained pages this check, ${lead}.${tail}`
      }
      else if (tail) {
        finding = tail.trim()
      }

      const evidence: AlertNoticeEvidenceItem[] = gainedErrors.slice(0, 5).map(issue => ({
        label: issue.label,
        value: `+${formatCount(issue.newCount)} new`,
        secondary: `${formatCount(issue.count)} total in this state`,
        tone: 'critical',
      }))

      return {
        shouldFire,
        reason,
        finding: shouldFire ? finding : undefined,
        evidence: shouldFire && evidence.length ? evidence : undefined,
        evidenceTotal: shouldFire ? gainedErrors.length : undefined,
        headlineIssueType,
        newExclusionCount: count,
        eventKey: shouldFire ? eventKey(trigger.presetId, ctx, headlineIssueType ?? 'excluded') : undefined,
        clearsIncident: !shouldFire,
      }
    }

    case 'sitemap-drop': {
      const history = ctx.sitemapHistory ?? []
      if (history.length < 2) {
        return {
          shouldFire: false,
          reason: 'Not enough sitemap snapshots to detect a persisted drop.',
        }
      }

      const collapse = classifyCurrentSitemapDrop(history)
      if (collapse._tag !== 'persisted') {
        return {
          shouldFire: false,
          reason: collapse._tag === 'awaiting_confirmation'
            ? 'Single sitemap URL drop observed; waiting for confirmation before alerting.'
            : 'Sitemap URL count is stable.',
          clearsIncident: collapse._tag === 'none' || collapse._tag === 'recovered_blip',
        }
      }

      const dropPct = collapse.highWater > 0
        ? Math.round(((collapse.highWater - collapse.current) / collapse.highWater) * 100)
        : 0

      return {
        shouldFire: true,
        reason: `Persisted sitemap URL drop detected: down ${dropPct}% from ${formatCount(collapse.highWater)} to ${formatCount(collapse.current)} URLs.`,
        evidence: [{
          label: 'Sitemap URLs',
          value: `${formatCount(collapse.current)} URLs`,
          secondary: `Down from ${formatCount(collapse.highWater)} URLs across recent snapshots`,
          tone: 'warning',
        }],
        eventKey: eventKey(trigger.presetId, ctx, 'persisted-collapse'),
        clearsIncident: false,
      }
    }
  }
}
