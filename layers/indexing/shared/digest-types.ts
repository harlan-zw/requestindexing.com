export interface IndexingDigestUrlChange {
  url: string
  /** ISO date string (YYYY-MM-DD or full ISO); rendered in UTC as e.g. Nov 24, 2026. */
  date: string
  /** Google's stated coverage reason from URL Inspection, if reported. */
  googleReason?: string | null
  previousState?: string | null
  currentState?: string | null
}

export interface IndexingDigestIssue {
  issueType: string
  label: string
  count: number
}

export interface IndexingDigestSiteSubmissions {
  googleAccepted: number
  googleTotal: number
  indexNowAccepted: number
  indexNowTotal: number
  automaticSending: boolean | null
}

export interface IndexingDigestSiteSitemaps {
  count: number
  totalUrls: number
  errors: number
  warnings: number
  collapsed: boolean
}

export interface IndexingDigestSite {
  siteId: string
  sitePublicId: string
  domain: string
  /** False when gscdump reads failed for this Site so zeros are never presented as measurements. */
  measured: boolean
  inspectedCount: number
  indexedCount: number
  indexedPercent: number | null
  /** Change in indexed URL count across the period window, or null if no baseline exists. */
  indexedDelta: number | null
  newlyIndexed: IndexingDigestUrlChange[]
  newlyIndexedTotal: number
  deindexed: IndexingDigestUrlChange[]
  deindexedTotal: number
  topIssues: IndexingDigestIssue[]
  submissions: IndexingDigestSiteSubmissions
  sitemaps: IndexingDigestSiteSitemaps
}

export interface IndexingDigestTotals {
  measured: boolean
  sitesCount: number
  measuredSitesCount: number
  totalInspected: number
  totalIndexed: number
  indexedPercent: number | null
  indexedDelta: number | null
  newlyIndexedCount: number
  deindexedCount: number
  submissionsGoogleAccepted: number
  submissionsIndexNowAccepted: number
  sitemapUrls: number
  sitemapErrors: number
}

export interface IndexingDigestPayload {
  version: 1
  period: string
  periodLabel: string
  windowDays: number
  generatedAt: string
  scopeLabel: string
  totals: IndexingDigestTotals
  sites: IndexingDigestSite[]
}

export interface PublicDigestResponse {
  id: string
  publicId: string
  period: string
  periodLabel: string
  generatedAt: string
  sentAt: string | null
  deliveryStatus: 'pending' | 'sent' | 'failed' | 'skipped'
  payload: IndexingDigestPayload
  isPublicView: boolean
  shareToken?: string
}

/**
 * Format a date string or Date in UTC as `Nov 24, 2026` (COPY.md rule: never
 * show raw ISO timestamps in user-visible UI).
 */
export function formatDigestUtcDate(value: string | Date | null | undefined): string {
  if (!value)
    return 'Unknown date'
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime()))
    return 'Unknown date'
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date)
}
