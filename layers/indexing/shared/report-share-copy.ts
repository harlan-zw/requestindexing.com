import type { IndexingDigestPayload } from './digest-types'

export interface ReportShareCopy {
  /** Indexed percentage across measured Sites, or null when unmeasured. */
  indexedPercent: number | null
  /** The public digest page meta description. */
  ogDescription: string
  /** Prefilled share text for social sharing. */
  shareText: string
}

/**
 * Copy a reader shares from a public Request Indexing digest page.
 * Adapted from nuxtseo.com's `reportShareCopy` to report observed Google URL
 * Inspection coverage without claiming traffic or guaranteed indexing.
 */
export function reportShareCopy(payload: IndexingDigestPayload): ReportShareCopy {
  const measuredSites = payload.sites.filter(site => site.measured)
  const totalsMeasured = payload.totals.measured && measuredSites.length > 0
  const siteLabel = payload.sites.length === 1
    ? (payload.sites[0]?.domain || payload.scopeLabel)
    : `${payload.sites.length} Sites`

  if (!totalsMeasured || payload.totals.totalInspected === 0) {
    return {
      indexedPercent: null,
      ogDescription: `Indexing summary for ${siteLabel} (${payload.periodLabel}).`,
      shareText: `${payload.periodLabel} indexing summary for ${siteLabel} on Request Indexing`,
    }
  }

  const pct = payload.totals.indexedPercent ?? Math.round((payload.totals.totalIndexed / payload.totals.totalInspected) * 100)
  const indexedStr = `${payload.totals.totalIndexed.toLocaleString('en-US')} of ${payload.totals.totalInspected.toLocaleString('en-US')} inspected URLs indexed (${pct}%)`
  const changeParts: string[] = []
  if (payload.totals.newlyIndexedCount > 0)
    changeParts.push(`+${payload.totals.newlyIndexedCount.toLocaleString('en-US')} newly indexed`)
  if (payload.totals.deindexedCount > 0)
    changeParts.push(`${payload.totals.deindexedCount.toLocaleString('en-US')} de-indexed`)
  const changeSuffix = changeParts.length ? ` (${changeParts.join(', ')})` : ''

  return {
    indexedPercent: pct,
    ogDescription: `Indexing summary for ${siteLabel}: ${indexedStr}${changeSuffix}.`,
    shareText: `${payload.periodLabel} indexing summary for ${siteLabel}: ${indexedStr}${changeSuffix}`,
  }
}
