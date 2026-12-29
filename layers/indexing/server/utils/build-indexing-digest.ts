import type { IndexingDigestIssue, IndexingDigestPayload, IndexingDigestSite, IndexingDigestUrlChange } from '../../shared/digest-types'
import { sitemapHistoryCollapsed } from '@gscdump/sdk/indexing'
import { and, eq } from 'drizzle-orm'
import { sites } from '#layers/pro-saas/server/database'

type Db = ReturnType<typeof useDrizzle>

export interface DigestSiteGscdumpSnapshot {
  indexing?: {
    trend?: Array<{ date: string, indexed?: number, total?: number }>
    meta?: { inspectedCount?: number, sitemapTotal?: number }
  } | null
  diagnostics?: {
    summary?: { totalUrls?: number, indexed?: number }
    issues?: Array<{ issueType: string, label?: string, count: number }>
  } | null
  transitions?: {
    transitions?: Array<{
      url: string
      transitionDate?: string
      detectedAt?: string
      previousVerdict?: string | null
      currentVerdict?: string | null
      previousState?: string | null
      currentState?: string | null
      coverageState?: string | null
      direction?: string | null
    }>
  } | null
  sitemaps?: {
    sitemaps?: Array<{ isIndex?: boolean, urlCount?: number, errors?: number, warnings?: number }>
    history?: Array<{ date: string, urlCount: number }>
  } | null
  indexNowReceipts?: Array<{ status?: string, httpStatus?: number | null, urlCount?: number, urls?: string[], submittedAt?: string, createdAt?: string }>
  googleReceipts?: Array<{ status?: string, httpStatus?: number | null, submittedAt?: string, createdAt?: string }>
  automaticSending?: boolean | null
}

export interface BuildIndexingDigestDeps {
  db: Db
  now?: Date
  readSiteSnapshot: (gscdumpSiteId: string, windowDays: number) => Promise<DigestSiteGscdumpSnapshot>
}

export interface BuildIndexingDigestInput {
  teamId: number
  siteId?: string | null
  period: string
  periodLabel: string
  windowDays: number
}

const MAX_URL_ROWS = 20

function isAcceptedReceipt(receipt: { status?: string, httpStatus?: number | null }, engine: 'google' | 'indexnow'): boolean {
  if (receipt.httpStatus === 200)
    return true
  if (engine === 'indexnow' && receipt.httpStatus === 202)
    return true
  return receipt.status === 'accepted' || receipt.status === 'success'
}

function receiptWithinWindow(receipt: { submittedAt?: string, createdAt?: string }, sinceMs: number): boolean {
  const raw = receipt.submittedAt ?? receipt.createdAt
  if (!raw)
    return true
  const ts = Date.parse(raw)
  return Number.isNaN(ts) || ts >= sinceMs
}

function classifyTransition(row: NonNullable<NonNullable<DigestSiteGscdumpSnapshot['transitions']>['transitions']>[number]): 'newly-indexed' | 'deindexed' | null {
  const dir = (row.direction ?? '').toLowerCase()
  if (dir === 'indexed' || dir === 'gained' || dir === 'recovered')
    return 'newly-indexed'
  if (dir === 'deindexed' || dir === 'dropped' || dir === 'lost' || dir === 'excluded')
    return 'deindexed'

  const prev = (row.previousVerdict ?? row.previousState ?? '').toUpperCase()
  const curr = (row.currentVerdict ?? row.currentState ?? '').toUpperCase()
  if (curr === 'PASS' && prev && prev !== 'PASS')
    return 'newly-indexed'
  if (prev === 'PASS' && curr && curr !== 'PASS')
    return 'deindexed'
  return null
}

function humanizeIssueType(issueType: string): string {
  return issueType
    .replace(/_/g, ' ')
    .replace(/\b\w/g, char => char.toUpperCase())
}

function summarizeSite(
  site: { id: string, publicId: string, domain: string | null, property: string },
  snapshot: DigestSiteGscdumpSnapshot | null,
  windowDays: number,
  now: Date,
): IndexingDigestSite {
  const domain = site.domain || site.property
  if (!snapshot || (!snapshot.diagnostics && !snapshot.indexing)) {
    return {
      siteId: site.id,
      sitePublicId: site.publicId,
      domain,
      measured: false,
      inspectedCount: 0,
      indexedCount: 0,
      indexedPercent: null,
      indexedDelta: null,
      newlyIndexed: [],
      newlyIndexedTotal: 0,
      deindexed: [],
      deindexedTotal: 0,
      topIssues: [],
      submissions: { googleAccepted: 0, googleTotal: 0, indexNowAccepted: 0, indexNowTotal: 0, automaticSending: null },
      sitemaps: { count: 0, totalUrls: 0, errors: 0, warnings: 0, collapsed: false },
    }
  }

  const trend = [...(snapshot.indexing?.trend ?? [])].sort((a, b) => a.date.localeCompare(b.date))
  const latestTrend = trend.at(-1)
  const earliestTrend = trend[0]

  const inspectedCount = snapshot.diagnostics?.summary?.totalUrls
    ?? snapshot.indexing?.meta?.inspectedCount
    ?? latestTrend?.total
    ?? 0
  const indexedCount = snapshot.diagnostics?.summary?.indexed
    ?? latestTrend?.indexed
    ?? 0
  const indexedPercent = inspectedCount > 0 ? Math.round((indexedCount / inspectedCount) * 100) : null
  const indexedDelta = trend.length >= 2 && typeof earliestTrend?.indexed === 'number' && typeof latestTrend?.indexed === 'number'
    ? latestTrend.indexed - earliestTrend.indexed
    : null

  const sinceMs = now.getTime() - windowDays * 24 * 60 * 60 * 1000
  const newlyIndexedAll: IndexingDigestUrlChange[] = []
  const deindexedAll: IndexingDigestUrlChange[] = []

  for (const row of snapshot.transitions?.transitions ?? []) {
    const rawDate = row.transitionDate ?? row.detectedAt ?? now.toISOString()
    const ts = Date.parse(rawDate)
    if (!Number.isNaN(ts) && ts < sinceMs)
      continue
    const kind = classifyTransition(row)
    if (kind === 'newly-indexed') {
      newlyIndexedAll.push({
        url: row.url,
        date: rawDate,
        googleReason: row.coverageState ?? row.currentState ?? null,
        previousState: row.previousState ?? row.previousVerdict ?? null,
        currentState: row.currentState ?? row.currentVerdict ?? null,
      })
    }
    else if (kind === 'deindexed') {
      deindexedAll.push({
        url: row.url,
        date: rawDate,
        googleReason: row.coverageState ?? row.currentState ?? 'Not indexed',
        previousState: row.previousState ?? row.previousVerdict ?? null,
        currentState: row.currentState ?? row.currentVerdict ?? null,
      })
    }
  }

  newlyIndexedAll.sort((a, b) => b.date.localeCompare(a.date))
  deindexedAll.sort((a, b) => b.date.localeCompare(a.date))

  const topIssues: IndexingDigestIssue[] = (snapshot.diagnostics?.issues ?? [])
    .filter(issue => issue.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, 6)
    .map(issue => ({
      issueType: issue.issueType,
      label: issue.label || humanizeIssueType(issue.issueType),
      count: issue.count,
    }))

  const googleWindow = (snapshot.googleReceipts ?? []).filter(r => receiptWithinWindow(r, sinceMs))
  const indexNowWindow = (snapshot.indexNowReceipts ?? []).filter(r => receiptWithinWindow(r, sinceMs))
  const googleAccepted = googleWindow.filter(r => isAcceptedReceipt(r, 'google')).length
  const indexNowAccepted = indexNowWindow.filter(r => isAcceptedReceipt(r, 'indexnow')).length

  const sitemapList = snapshot.sitemaps?.sitemaps ?? []
  const sitemapHistory = snapshot.sitemaps?.history ?? []
  const totalSitemapUrls = sitemapList
    .filter(s => !s.isIndex)
    .reduce((sum, s) => sum + (s.urlCount ?? 0), 0)
  const sitemapErrors = sitemapList.reduce((sum, s) => sum + (s.errors ?? 0), 0)
  const sitemapWarnings = sitemapList.reduce((sum, s) => sum + (s.warnings ?? 0), 0)

  return {
    siteId: site.id,
    sitePublicId: site.publicId,
    domain,
    measured: true,
    inspectedCount,
    indexedCount,
    indexedPercent,
    indexedDelta,
    newlyIndexed: newlyIndexedAll.slice(0, MAX_URL_ROWS),
    newlyIndexedTotal: newlyIndexedAll.length,
    deindexed: deindexedAll.slice(0, MAX_URL_ROWS),
    deindexedTotal: deindexedAll.length,
    topIssues,
    submissions: {
      googleAccepted,
      googleTotal: googleWindow.length,
      indexNowAccepted,
      indexNowTotal: indexNowWindow.length,
      automaticSending: snapshot.automaticSending ?? null,
    },
    sitemaps: {
      count: sitemapList.length,
      totalUrls: totalSitemapUrls,
      errors: sitemapErrors,
      warnings: sitemapWarnings,
      collapsed: sitemapHistory.length >= 2 ? sitemapHistoryCollapsed(sitemapHistory) : false,
    },
  }
}

export async function buildIndexingDigestPayload(
  deps: BuildIndexingDigestDeps,
  input: BuildIndexingDigestInput,
): Promise<IndexingDigestPayload> {
  const now = deps.now ?? new Date()
  const siteRows = await deps.db.select({
    id: sites.id,
    publicId: sites.publicId,
    domain: sites.domain,
    property: sites.property,
    gscdumpSiteId: sites.gscdumpSiteId,
  })
    .from(sites)
    .where(and(
      eq(sites.teamId, input.teamId),
      eq(sites.active, true),
      ...(input.siteId ? [eq(sites.id, input.siteId)] : []),
    ))
    .all()

  const breakdowns: IndexingDigestSite[] = []
  for (const site of siteRows) {
    if (!site.gscdumpSiteId) {
      breakdowns.push(summarizeSite(site, null, input.windowDays, now))
      continue
    }
    const snapshot = await deps.readSiteSnapshot(site.gscdumpSiteId, input.windowDays).catch(() => null)
    breakdowns.push(summarizeSite(site, snapshot, input.windowDays, now))
  }

  const measuredSites = breakdowns.filter(site => site.measured)
  const totalInspected = measuredSites.reduce((sum, s) => sum + s.inspectedCount, 0)
  const totalIndexed = measuredSites.reduce((sum, s) => sum + s.indexedCount, 0)
  const deltaSites = measuredSites.filter(s => s.indexedDelta !== null)
  const indexedDelta = deltaSites.length
    ? deltaSites.reduce((sum, s) => sum + (s.indexedDelta ?? 0), 0)
    : null

  const scopeLabel = breakdowns.length === 1
    ? breakdowns[0]!.domain
    : `${breakdowns.length} ${breakdowns.length === 1 ? 'Site' : 'Sites'}`

  return {
    version: 1,
    period: input.period,
    periodLabel: input.periodLabel,
    windowDays: input.windowDays,
    generatedAt: now.toISOString(),
    scopeLabel,
    totals: {
      measured: measuredSites.length > 0,
      sitesCount: breakdowns.length,
      measuredSitesCount: measuredSites.length,
      totalInspected,
      totalIndexed,
      indexedPercent: totalInspected > 0 ? Math.round((totalIndexed / totalInspected) * 100) : null,
      indexedDelta,
      newlyIndexedCount: measuredSites.reduce((sum, s) => sum + s.newlyIndexedTotal, 0),
      deindexedCount: measuredSites.reduce((sum, s) => sum + s.deindexedTotal, 0),
      submissionsGoogleAccepted: measuredSites.reduce((sum, s) => sum + s.submissions.googleAccepted, 0),
      submissionsIndexNowAccepted: measuredSites.reduce((sum, s) => sum + s.submissions.indexNowAccepted, 0),
      sitemapUrls: measuredSites.reduce((sum, s) => sum + s.sitemaps.totalUrls, 0),
      sitemapErrors: measuredSites.reduce((sum, s) => sum + s.sitemaps.errors, 0),
    },
    sites: breakdowns,
  }
}

/**
 * Default live reader backed by `useGscdumpClient()`.
 * Kept in its own factory so scheduled tasks and API routes share one read path.
 */
export function createGscdumpDigestSnapshotReader(
  client: {
    getIndexing: (siteId: string, days?: number) => Promise<unknown>
    getIndexingDiagnostics: (siteId: string) => Promise<unknown>
    listIndexingTransitions: (siteId: string, query?: { days?: number, limit?: number }) => Promise<unknown>
    getSitemaps: (siteId: string) => Promise<unknown>
    listIndexNowSubmissions: (siteId: string, query?: { limit?: number }) => Promise<unknown>
    listGoogleSubmissions: (siteId: string, query?: { limit?: number }) => Promise<unknown>
    getIndexNowConnection: (siteId: string) => Promise<unknown>
  },
): (gscdumpSiteId: string, windowDays: number) => Promise<DigestSiteGscdumpSnapshot> {
  return async (gscdumpSiteId, windowDays) => {
    const [indexing, diagnostics, transitions, sitemaps, indexNow, google, connection] = await Promise.all([
      client.getIndexing(gscdumpSiteId, windowDays).catch(() => null),
      client.getIndexingDiagnostics(gscdumpSiteId).catch(() => null),
      client.listIndexingTransitions(gscdumpSiteId, { days: windowDays, limit: 200 }).catch(() => null),
      client.getSitemaps(gscdumpSiteId).catch(() => null),
      client.listIndexNowSubmissions(gscdumpSiteId, { limit: 100 }).catch(() => null),
      client.listGoogleSubmissions(gscdumpSiteId, { limit: 100 }).catch(() => null),
      client.getIndexNowConnection(gscdumpSiteId).catch(() => null),
    ])

    const indexNowData = indexNow as { submissionReceipts?: DigestSiteGscdumpSnapshot['indexNowReceipts'] } | null
    const googleData = google as { submissionReceipts?: DigestSiteGscdumpSnapshot['googleReceipts'] } | null
    const connData = connection as { automaticSending?: boolean } | null

    return {
      indexing: indexing as DigestSiteGscdumpSnapshot['indexing'],
      diagnostics: diagnostics as DigestSiteGscdumpSnapshot['diagnostics'],
      transitions: transitions as DigestSiteGscdumpSnapshot['transitions'],
      sitemaps: sitemaps as DigestSiteGscdumpSnapshot['sitemaps'],
      indexNowReceipts: indexNowData?.submissionReceipts ?? [],
      googleReceipts: googleData?.submissionReceipts ?? [],
      automaticSending: typeof connData?.automaticSending === 'boolean' ? connData.automaticSending : null,
    }
  }
}
