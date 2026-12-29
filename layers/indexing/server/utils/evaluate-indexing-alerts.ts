import type { GscdumpV1OperationResponse } from '@gscdump/sdk/v1'
import type { NotificationRolloutConfig } from '#layers/pro-saas/server/utils/notifications/rollout'
import type { IndexingAlertEvaluationContext, IndexingIssueReading } from './alert-trigger-evaluator'
import { and, eq } from 'drizzle-orm'
import { indexingAlertRules, sites } from '#layers/pro-saas/server/database'
import { resolveRolloutState } from '#layers/pro-saas/server/utils/notifications/rollout'
import { INDEXING_ALERT_PRESETS } from '../../shared/alert-triggers'
import { stageAlertDelivery } from './alert-delivery-outbox'
import { claimAlertIncident, resolveAlertIncidents } from './alert-incident-claims'
import { evaluateIndexingAlertTrigger } from './alert-trigger-evaluator'

type Db = ReturnType<typeof useDrizzle>
type GscdumpIndexingV1 = GscdumpV1OperationResponse<'partner.sites.indexing.get'>['data']
type GscdumpDiagnosticsV1 = GscdumpV1OperationResponse<'partner.sites.indexing.diagnostics.get'>['data']
type GscdumpSitemapsV1 = GscdumpV1OperationResponse<'partner.sites.sitemaps.get'>['data']
type GscdumpTransitionsResponse = GscdumpV1OperationResponse<'partner.sites.indexing.transitions.list'>['data']

const DAY_MS = 24 * 60 * 60 * 1000
const TRANSITION_LOOKBACK_DAYS = 7

function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10)
}

export interface EvaluateSiteAlertsDeps {
  db: Db
  now?: Date
  baseUrl: string
  rollout: NotificationRolloutConfig
  readEvaluationContext: (gscdumpSiteId: string) => Promise<IndexingAlertEvaluationContext>
}

export interface EvaluateAlertsReport {
  rulesEvaluated: number
  sitesEvaluated: number
  staged: number
  resolved: number
}

function alertPhaseForPreset(rollout: NotificationRolloutConfig, presetId: string): 'off' | 'shadow' | 'live' {
  const resolution = resolveRolloutState({
    type: 'alert_notice',
    presetId,
    flags: rollout.flags,
    overrides: rollout.overrides,
  })
  return resolution._tag === 'resolved' ? resolution.state : 'off'
}

/**
 * Evaluate all enabled threshold alert rules (`indexed-pages-drop`,
 * `new-indexing-issues`, `sitemap-drop`) against gscdump indexing data,
 * claiming incidents and staging durable outbox rows.
 */
export async function evaluateEnabledIndexingAlerts(deps: EvaluateSiteAlertsDeps): Promise<EvaluateAlertsReport> {
  const now = deps.now ?? new Date()
  const rules = await deps.db.select()
    .from(indexingAlertRules)
    .where(and(
      eq(indexingAlertRules.disabled, false),
      eq(indexingAlertRules.kind, 'threshold'),
    ))
    .all()

  if (!rules.length)
    return { rulesEvaluated: 0, sitesEvaluated: 0, staged: 0, resolved: 0 }

  const contextCache = new Map<string, IndexingAlertEvaluationContext | null>()
  let sitesEvaluated = 0
  let staged = 0
  let resolved = 0
  const cleanBase = deps.baseUrl.replace(/\/+$/u, '')

  for (const rule of rules) {
    const scopedSites = await deps.db.select({
      id: sites.id,
      publicId: sites.publicId,
      domain: sites.domain,
      property: sites.property,
      gscdumpSiteId: sites.gscdumpSiteId,
    })
      .from(sites)
      .where(and(
        eq(sites.teamId, rule.teamId),
        eq(sites.active, true),
        ...(rule.siteId ? [eq(sites.id, rule.siteId)] : []),
      ))
      .all()

    const phase = alertPhaseForPreset(deps.rollout, rule.presetId)
    const preset = INDEXING_ALERT_PRESETS[rule.presetId]

    for (const site of scopedSites) {
      if (!site.gscdumpSiteId)
        continue
      sitesEvaluated++

      let ctx = contextCache.get(site.gscdumpSiteId)
      if (ctx === undefined) {
        ctx = await deps.readEvaluationContext(site.gscdumpSiteId).catch(() => null)
        contextCache.set(site.gscdumpSiteId, ctx)
      }
      if (!ctx)
        continue

      const evaluation = evaluateIndexingAlertTrigger(
        { presetId: rule.presetId, params: rule.params },
        { ...ctx, sourceKey: site.id },
      )

      if (!evaluation.shouldFire) {
        if (evaluation.clearsIncident)
          resolved += await resolveAlertIncidents(deps.db, { alertId: rule.id, siteId: site.id }, { now })
        continue
      }

      const sourceEventKey = evaluation.eventKey ?? `${rule.presetId}:${site.id}`
      const incidentKey = phase === 'live' ? sourceEventKey : `${phase}:${sourceEventKey}`
      const siteUrl = site.domain || site.property
      const link = `${cleanBase}/pro/dashboard/sites/${site.publicId}/indexing`

      const claim = await claimAlertIncident(deps.db, {
        alertId: rule.id,
        eventKey: incidentKey,
        siteId: site.id,
        deliveryIntent: {
          deliveryPhase: phase,
          presetId: rule.presetId,
          sourceEventKey,
          label: rule.name || preset.label,
          reason: evaluation.reason,
          finding: evaluation.finding,
          evidence: evaluation.evidence,
          evidenceTotal: evaluation.evidenceTotal,
          siteUrl,
          link,
        },
      }, { now })

      if (!claim)
        continue

      await stageAlertDelivery(deps.db, {
        deliveryPhase: phase,
        presetId: rule.presetId,
        sourceEventKey,
        claim,
        teamId: rule.teamId,
        siteId: site.id,
        label: rule.name || preset.label,
        reason: evaluation.reason,
        finding: evaluation.finding,
        evidence: evaluation.evidence,
        evidenceTotal: evaluation.evidenceTotal,
        siteUrl,
        link,
      }, { now })
      staged++
    }

    await deps.db.update(indexingAlertRules)
      .set({ lastEvaluatedAt: now, updatedAt: now })
      .where(eq(indexingAlertRules.id, rule.id))
  }

  return {
    rulesEvaluated: rules.length,
    sitesEvaluated,
    staged,
    resolved,
  }
}

export interface GscdumpAlertClient {
  getIndexing: (siteId: string, days?: number) => Promise<Pick<GscdumpIndexingV1, 'trend'>>
  getIndexingDiagnostics: (siteId: string) => Promise<Pick<GscdumpDiagnosticsV1, 'summary' | 'issues'>>
  listIndexingTransitions: (
    siteId: string,
    query?: {
      startDate?: string
      endDate?: string
      field?: 'indexStatus' | 'coverageState' | 'googleCanonical' | 'robotsTxtState' | 'indexingState' | 'pageFetchState'
      limit?: number
      offset?: number
    },
  ) => Promise<GscdumpTransitionsResponse>
  getSitemaps: (siteId: string) => Promise<Pick<GscdumpSitemapsV1, 'history'>>
}

/** Build an alert evaluation context from live gscdump indexing, diagnostics, transitions, and sitemaps endpoints. */
export function createGscdumpAlertContextReader(
  client: GscdumpAlertClient,
  opts: { now?: () => Date } = {},
): (gscdumpSiteId: string) => Promise<IndexingAlertEvaluationContext> {
  return async (gscdumpSiteId) => {
    const now = opts.now ? opts.now() : new Date()
    const endDate = utcDay(now)
    const startDate = utcDay(new Date(now.getTime() - (TRANSITION_LOOKBACK_DAYS - 1) * DAY_MS))

    const [indexing, diagnostics, indexStatusTransitions, coverageTransitions, sitemaps] = await Promise.all([
      client.getIndexing(gscdumpSiteId, 28).catch(() => null),
      client.getIndexingDiagnostics(gscdumpSiteId).catch(() => null),
      client.listIndexingTransitions(gscdumpSiteId, { field: 'indexStatus', startDate, endDate, limit: 500 }).catch(() => null),
      client.listIndexingTransitions(gscdumpSiteId, { field: 'coverageState', startDate, endDate, limit: 500 }).catch(() => null),
      client.getSitemaps(gscdumpSiteId).catch(() => null),
    ])

    const trend = [...(indexing?.trend ?? [])]
      .filter((point): point is typeof point & { indexedCount: number } => typeof point.indexedCount === 'number')
      .sort((a, b) => a.date.localeCompare(b.date))
    const latest = trend.at(-1)
    const previous = trend.length >= 2 ? trend.at(-2) : undefined
    const indexedPages = latest && previous
      ? { current: latest.indexedCount, previous: previous.indexedCount }
      : diagnostics?.summary && typeof diagnostics.summary.indexed === 'number' && previous
        ? { current: diagnostics.summary.indexed, previous: previous.indexedCount }
        : undefined

    // Map latest observed Google coverageState per URL so de-indexed alerts show concrete reasons.
    const latestCoverageByUrl = new Map<string, { changedBefore: string, coverageState: string }>()
    for (const row of coverageTransitions?.transitions ?? []) {
      if (row.field !== 'coverageState' || !row.toValue)
        continue
      const prev = latestCoverageByUrl.get(row.url)
      if (!prev || row.changedBefore >= prev.changedBefore)
        latestCoverageByUrl.set(row.url, { changedBefore: row.changedBefore, coverageState: row.toValue })
    }

    // Count newly de-indexed URLs in the recent 7-day transition window per reason.
    // Follows `changesRollupFromTransitions`: only `indexStatus` transitions leaving `PASS` count.
    const seenDeindexedUrls = new Set<string>()
    const newlyExcludedByReason = new Map<string, { label: string, count: number }>()
    for (const row of indexStatusTransitions?.transitions ?? []) {
      if (row.field !== 'indexStatus')
        continue
      if (row.fromValue !== 'PASS' || row.toValue == null || row.toValue === 'PASS')
        continue
      const day = row.changedBefore.slice(0, 10)
      if (day < startDate || day > endDate)
        continue
      if (seenDeindexedUrls.has(row.url))
        continue
      seenDeindexedUrls.add(row.url)

      const label = latestCoverageByUrl.get(row.url)?.coverageState || row.toValue || 'Excluded'
      const reasonKey = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'excluded'
      const current = newlyExcludedByReason.get(reasonKey) ?? { label, count: 0 }
      current.count++
      newlyExcludedByReason.set(reasonKey, current)
    }

    const totalNewlyExcluded = seenDeindexedUrls.size
    const standingByType = new Map((diagnostics?.issues ?? []).map(issue => [issue.type, issue.count]))
    const indexingIssues: IndexingIssueReading[] = [...newlyExcludedByReason.entries()].map(([type, info]) => ({
      type,
      label: info.label,
      count: Math.max(standingByType.get(type) ?? 0, info.count),
      newCount: info.count,
      severity: 'error',
    }))

    const standingNotIndexed = diagnostics?.summary
      ? Math.max(0, (diagnostics.summary.totalUrls ?? 0) - (diagnostics.summary.indexed ?? 0))
      : totalNewlyExcluded

    return {
      indexedPages,
      indexingIssues,
      notIndexed: totalNewlyExcluded > 0
        ? { label: 'Not indexed', count: standingNotIndexed, newCount: totalNewlyExcluded, severity: 'error' }
        : undefined,
      sitemapHistory: sitemaps?.history ?? [],
    }
  }
}
