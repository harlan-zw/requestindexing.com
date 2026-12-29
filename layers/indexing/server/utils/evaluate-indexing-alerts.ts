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

/** Build an alert evaluation context from live gscdump indexing, diagnostics, and sitemaps endpoints. */
export function createGscdumpAlertContextReader(
  client: {
    getIndexing: (siteId: string, days?: number) => Promise<unknown>
    getIndexingDiagnostics: (siteId: string) => Promise<unknown>
    listIndexingTransitions: (siteId: string, query?: { days?: number, limit?: number }) => Promise<unknown>
    getSitemaps: (siteId: string) => Promise<unknown>
  },
): (gscdumpSiteId: string) => Promise<IndexingAlertEvaluationContext> {
  return async (gscdumpSiteId) => {
    const [indexingRaw, diagnosticsRaw, transitionsRaw, sitemapsRaw] = await Promise.all([
      client.getIndexing(gscdumpSiteId, 28).catch(() => null),
      client.getIndexingDiagnostics(gscdumpSiteId).catch(() => null),
      client.listIndexingTransitions(gscdumpSiteId, { days: 7, limit: 200 }).catch(() => null),
      client.getSitemaps(gscdumpSiteId).catch(() => null),
    ])

    const indexing = indexingRaw as { trend?: Array<{ date: string, indexed?: number, total?: number }> } | null
    const diagnostics = diagnosticsRaw as {
      summary?: { totalUrls?: number, indexed?: number }
      issues?: Array<{ issueType: string, label?: string, count: number }>
    } | null
    const transitions = transitionsRaw as {
      transitions?: Array<{
        previousVerdict?: string | null
        currentVerdict?: string | null
        currentState?: string | null
        coverageState?: string | null
        direction?: string | null
        issueType?: string | null
      }>
    } | null
    const sitemaps = sitemapsRaw as { history?: Array<{ date: string, urlCount: number }> } | null

    const trend = [...(indexing?.trend ?? [])].sort((a, b) => a.date.localeCompare(b.date))
    const latest = trend.at(-1)
    const previous = trend.length >= 2 ? trend.at(-2) : undefined
    const indexedPages = latest && typeof latest.indexed === 'number' && previous && typeof previous.indexed === 'number'
      ? { current: latest.indexed, previous: previous.indexed }
      : diagnostics?.summary && typeof diagnostics.summary.indexed === 'number' && typeof previous?.indexed === 'number'
        ? { current: diagnostics.summary.indexed, previous: previous.indexed }
        : undefined

    // Count newly de-indexed / excluded pages in the recent 7-day transition window per reason.
    const newlyExcludedByReason = new Map<string, { label: string, count: number }>()
    let totalNewlyExcluded = 0
    for (const row of transitions?.transitions ?? []) {
      const dir = (row.direction ?? '').toLowerCase()
      const isDeindexed = dir === 'deindexed' || dir === 'dropped' || dir === 'lost' || dir === 'excluded'
        || ((row.previousVerdict ?? '').toUpperCase() === 'PASS' && (row.currentVerdict ?? '').toUpperCase() !== 'PASS')
      if (!isDeindexed)
        continue
      totalNewlyExcluded++
      const reasonKey = row.issueType || (row.coverageState || row.currentState || 'excluded').toLowerCase().replace(/[^a-z0-9]+/g, '_')
      const label = row.coverageState || row.currentState || 'Excluded'
      const current = newlyExcludedByReason.get(reasonKey) ?? { label, count: 0 }
      current.count++
      newlyExcludedByReason.set(reasonKey, current)
    }

    const standingByType = new Map((diagnostics?.issues ?? []).map(i => [i.issueType, i.count]))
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
