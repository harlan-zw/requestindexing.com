import type { GoogleSubmissionReceiptV1, IndexNowConnectionV1, IndexNowSubmissionReceiptV1 } from '@gscdump/contracts/v1'
import type { GscdumpV1OperationResponse } from '@gscdump/sdk/v1'
import type { IndexingDigestIssue, IndexingDigestPayload, IndexingDigestSite, IndexingDigestUrlChange } from '../../shared/digest-types'
import { sitemapHistoryCollapsed } from '@gscdump/sdk/indexing'
import { and, eq } from 'drizzle-orm'
import { sites } from '#layers/pro-saas/server/database'
import { automaticSendingOf, readReceiptWindow } from '../../shared/submissions'

type Db = ReturnType<typeof useDrizzle>
type GscdumpIndexingV1 = GscdumpV1OperationResponse<'partner.sites.indexing.get'>['data']
type GscdumpDiagnosticsV1 = GscdumpV1OperationResponse<'partner.sites.indexing.diagnostics.get'>['data']
type GscdumpSitemapsV1 = GscdumpV1OperationResponse<'partner.sites.sitemaps.get'>['data']
type GscdumpTransitionsResponse = GscdumpV1OperationResponse<'partner.sites.indexing.transitions.list'>['data']
type GscdumpIndexNowReceiptsResponse = GscdumpV1OperationResponse<'partner.sites.indexing.indexnow.submissions.list'>['data']
type GscdumpGoogleReceiptsResponse = GscdumpV1OperationResponse<'partner.sites.indexing.google.submissions.list'>['data']

const DAY_MS = 24 * 60 * 60 * 1000
const MAX_URL_ROWS = 20

function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10)
}

export interface DigestDateWindow {
  /** Inclusive UTC start date (`YYYY-MM-DD`). */
  startDate: string
  /** Inclusive UTC end date (`YYYY-MM-DD`). */
  endDate: string
  windowDays: number
}

export interface DigestSiteGscdumpSnapshot {
  indexing?: Pick<GscdumpIndexingV1, 'trend' | 'meta'> | null
  diagnostics?: Pick<GscdumpDiagnosticsV1, 'summary' | 'issues'> | null
  transitions?: GscdumpTransitionsResponse | null
  coverageTransitions?: GscdumpTransitionsResponse | null
  sitemaps?: Pick<GscdumpSitemapsV1, 'sitemaps' | 'history'> | null
  indexNowReceipts?: readonly IndexNowSubmissionReceiptV1[]
  googleReceipts?: readonly GoogleSubmissionReceiptV1[]
  indexNowConnection?: IndexNowConnectionV1 | null
}

export interface BuildIndexingDigestDeps {
  db: Db
  now?: Date
  readSiteSnapshot: (gscdumpSiteId: string, window: DigestDateWindow) => Promise<DigestSiteGscdumpSnapshot>
}

export interface BuildIndexingDigestInput {
  teamId: number
  siteId?: string | null
  period: string
  periodLabel: string
  windowDays: number
  startDate?: string
  endDate?: string
}

function resolveDateWindow(input: Pick<BuildIndexingDigestInput, 'windowDays' | 'startDate' | 'endDate'>, now: Date): DigestDateWindow {
  const endDate = input.endDate ?? utcDay(now)
  const startDate = input.startDate ?? utcDay(new Date(Date.parse(`${endDate}T00:00:00Z`) - Math.max(0, input.windowDays - 1) * DAY_MS))
  return { startDate, endDate, windowDays: input.windowDays }
}

function receiptWithinRange(receipt: { createdAt: string }, startMs: number, endMs: number): boolean {
  const ts = Date.parse(receipt.createdAt)
  if (Number.isNaN(ts))
    return false
  return ts >= startMs && ts <= endMs
}

function humanizeIssueType(issueType: string): string {
  return issueType
    .replace(/_/g, ' ')
    .replace(/\b\w/g, char => char.toUpperCase())
}

function automaticSendingBoolean(connection: IndexNowConnectionV1 | null | undefined): boolean | null {
  if (!connection)
    return null
  const state = automaticSendingOf(connection)
  if (!state)
    return null
  return state._tag === 'on'
}

function summarizeSite(
  site: { id: string, publicId: string, domain: string | null, property: string },
  snapshot: DigestSiteGscdumpSnapshot | null,
  window: DigestDateWindow,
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

  const trend = [...(snapshot.indexing?.trend ?? [])]
    .filter(point => point.date >= window.startDate && point.date <= window.endDate)
    .sort((a, b) => a.date.localeCompare(b.date))
  const measuredTrend = trend.filter((point): point is typeof point & { indexedCount: number } => typeof point.indexedCount === 'number')
  const latestTrend = measuredTrend.at(-1)
  const earliestTrend = measuredTrend[0]

  const isClosedHistoricalWindow = window.endDate < utcDay(now)
  const inspectedCount = isClosedHistoricalWindow
    ? (latestTrend?.totalUrls ?? snapshot.diagnostics?.summary?.totalUrls ?? snapshot.indexing?.meta?.inspectedCount ?? 0)
    : (snapshot.diagnostics?.summary?.totalUrls ?? snapshot.indexing?.meta?.inspectedCount ?? latestTrend?.totalUrls ?? 0)
  const indexedCount = isClosedHistoricalWindow
    ? (latestTrend?.indexedCount ?? snapshot.diagnostics?.summary?.indexed ?? 0)
    : (snapshot.diagnostics?.summary?.indexed ?? latestTrend?.indexedCount ?? 0)
  const indexedPercent = inspectedCount > 0 ? Math.round((indexedCount / inspectedCount) * 100) : null
  const indexedDelta = measuredTrend.length >= 2 && earliestTrend && latestTrend
    ? latestTrend.indexedCount - earliestTrend.indexedCount
    : null

  // Index coverageState transitions within the range to attach concrete Google reasons to de-indexed URLs.
  const coverageByUrl = new Map<string, { changedBefore: string, value: string }>()
  for (const row of snapshot.coverageTransitions?.transitions ?? []) {
    if (row.field !== 'coverageState' || !row.toValue)
      continue
    const day = row.changedBefore.slice(0, 10)
    if (day < window.startDate || day > window.endDate)
      continue
    const prev = coverageByUrl.get(row.url)
    if (!prev || row.changedBefore >= prev.changedBefore)
      coverageByUrl.set(row.url, { changedBefore: row.changedBefore, value: row.toValue })
  }

  const newlyIndexedAll: IndexingDigestUrlChange[] = []
  const deindexedAll: IndexingDigestUrlChange[] = []

  for (const row of snapshot.transitions?.transitions ?? []) {
    if (row.field !== 'indexStatus')
      continue
    if (row.fromValue == null || row.toValue == null)
      continue
    const wasIndexed = row.fromValue === 'PASS'
    const isIndexed = row.toValue === 'PASS'
    if (wasIndexed === isIndexed)
      continue
    const day = row.changedBefore.slice(0, 10)
    if (day < window.startDate || day > window.endDate)
      continue

    const googleReason = coverageByUrl.get(row.url)?.value ?? null
    if (isIndexed) {
      newlyIndexedAll.push({
        url: row.url,
        date: row.changedBefore,
        googleReason,
        previousState: row.fromValue,
        currentState: row.toValue,
      })
    }
    else {
      deindexedAll.push({
        url: row.url,
        date: row.changedBefore,
        googleReason: googleReason ?? 'Not indexed',
        previousState: row.fromValue,
        currentState: row.toValue,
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
      issueType: issue.type,
      label: issue.label || humanizeIssueType(issue.type),
      count: issue.count,
    }))

  const startMs = Date.parse(`${window.startDate}T00:00:00.000Z`)
  const endMs = Date.parse(`${window.endDate}T23:59:59.999Z`)
  const googleWindow = (snapshot.googleReceipts ?? []).filter(r => receiptWithinRange(r, startMs, endMs))
  const indexNowWindow = (snapshot.indexNowReceipts ?? []).filter(r => receiptWithinRange(r, startMs, endMs))
  const googleAccepted = googleWindow.filter(r => r._tag === 'accepted').length
  const indexNowAccepted = indexNowWindow.filter(r => r._tag === 'accepted').length

  const sitemapList = (snapshot.sitemaps?.sitemaps ?? []).filter(s => s.feed?._tag !== 'dropped')
  const sitemapHistory = (snapshot.sitemaps?.history ?? [])
    .filter(point => point.date >= window.startDate && point.date <= window.endDate)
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
      automaticSending: automaticSendingBoolean(snapshot.indexNowConnection),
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
  const window = resolveDateWindow(input, now)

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
      breakdowns.push(summarizeSite(site, null, window, now))
      continue
    }
    const snapshot = await deps.readSiteSnapshot(site.gscdumpSiteId, window).catch(() => null)
    breakdowns.push(summarizeSite(site, snapshot, window, now))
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
    windowDays: window.windowDays,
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

export interface GscdumpDigestClient {
  getIndexing: (siteId: string, days?: number) => Promise<Pick<GscdumpIndexingV1, 'trend' | 'meta'>>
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
  getSitemaps: (siteId: string) => Promise<Pick<GscdumpSitemapsV1, 'sitemaps' | 'history'>>
  listIndexNowSubmissions: (siteId: string, query?: { limit?: number, offset?: number }) => Promise<GscdumpIndexNowReceiptsResponse>
  listGoogleSubmissions: (siteId: string, query?: { limit?: number, offset?: number }) => Promise<GscdumpGoogleReceiptsResponse>
  getIndexNowConnection: (siteId: string) => Promise<IndexNowConnectionV1>
}

/**
 * Default live reader backed by `useGscdumpClient()`.
 * Kept in its own factory so scheduled tasks and API routes share one typed read path.
 */
export function createGscdumpDigestSnapshotReader(
  client: GscdumpDigestClient,
  opts: { now?: () => Date } = {},
): (gscdumpSiteId: string, window: DigestDateWindow) => Promise<DigestSiteGscdumpSnapshot> {
  return async (gscdumpSiteId, window) => {
    const now = opts.now ? opts.now() : new Date()
    const startMs = Date.parse(`${window.startDate}T00:00:00.000Z`)
    const daysFromStartToNow = Number.isNaN(startMs)
      ? window.windowDays
      : Math.min(90, Math.max(window.windowDays, Math.ceil((now.getTime() - startMs) / DAY_MS) + 1))
    const sinceIso = `${window.startDate}T00:00:00.000Z`

    const [indexing, diagnostics, transitions, coverageTransitions, sitemaps, indexNowWindow, googleWindow, connection] = await Promise.all([
      client.getIndexing(gscdumpSiteId, daysFromStartToNow).catch(() => null),
      client.getIndexingDiagnostics(gscdumpSiteId).catch(() => null),
      client.listIndexingTransitions(gscdumpSiteId, {
        field: 'indexStatus',
        startDate: window.startDate,
        endDate: window.endDate,
        limit: 500,
      }).catch(() => null),
      client.listIndexingTransitions(gscdumpSiteId, {
        field: 'coverageState',
        startDate: window.startDate,
        endDate: window.endDate,
        limit: 500,
      }).catch(() => null),
      client.getSitemaps(gscdumpSiteId).catch(() => null),
      readReceiptWindow(async (offset, limit) => {
        const page = await client.listIndexNowSubmissions(gscdumpSiteId, { limit, offset })
        return { receipts: page.submissionReceipts, hasMore: page.pagination.hasMore }
      }, sinceIso).catch(() => ({ receipts: [], partial: false })),
      readReceiptWindow(async (offset, limit) => {
        const page = await client.listGoogleSubmissions(gscdumpSiteId, { limit, offset })
        return { receipts: page.submissionReceipts, hasMore: page.pagination.hasMore }
      }, sinceIso).catch(() => ({ receipts: [], partial: false })),
      client.getIndexNowConnection(gscdumpSiteId).catch(() => null),
    ])

    return {
      indexing,
      diagnostics,
      transitions,
      coverageTransitions,
      sitemaps,
      indexNowReceipts: indexNowWindow.receipts,
      googleReceipts: googleWindow.receipts,
      indexNowConnection: connection,
    }
  }
}
