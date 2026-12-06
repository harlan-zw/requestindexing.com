// Default Sitemap selection for `/pro/dashboard/sites/[id]/indexing/sitemaps`.
// Live sitemaps always outrank dropped feeds. When `siteHost` is known, any
// live in-host sitemap strictly outranks off-host sitemaps regardless of
// off-host URL counts, errors, or warnings. Within the same host tier, prefers
// sitemaps with active errors, fetch errors, or warnings so problems are
// immediately visible. When healthy, prefers populated primary non-media
// sitemaps (`urlCount > 0`) over secondary media/news sitemaps and empty
// sitemaps. Dropped feeds rank last and are selected only when every sitemap is
// dropped.

export interface DefaultSitemapCandidate {
  path: string
  isIndex?: boolean | null
  urlCount: number
  errors?: number | null
  warnings?: number | null
  lastError?: string | null
  isPending?: boolean | null
  feed?: { _tag: string } | null
}

export interface SelectDefaultSitemapOptions {
  /** Registered host (or Site URL) for the active Site, used to prefer in-host sitemaps over off-host sitemaps. */
  siteHost?: string | null
}

const SECONDARY_MEDIA_SITEMAP_RE = /(?:^|[-_.])(?:images?|videos?|media|news)(?:[-_.\d]|$)/i

export function normalizeSitemapHost(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  if (!trimmed)
    return null
  const bare = trimmed.replace(/^sc-domain:/i, '')
  const parsed = URL.parse(bare.includes('://') ? bare : `https://${bare}`)
  return parsed?.hostname.toLowerCase().replace(/\.+$/, '') || null
}

function candidateHost(path: string): string | null {
  return URL.parse(path)?.hostname.toLowerCase().replace(/\.+$/, '') || null
}

/**
 * True when `path` belongs to `siteHost` (or when either host cannot be
 * resolved, such as a relative sitemap path or an unset Site host).
 */
export function isSitemapOnSiteHost(path: string, siteHost: string | null | undefined): boolean {
  const normalizedSiteHost = normalizeSitemapHost(siteHost)
  if (!normalizedSiteHost)
    return true
  const host = candidateHost(path)
  return host === null || host === normalizedSiteHost
}

function hostMatchRank(candidate: DefaultSitemapCandidate, siteHost: string | null): number {
  if (!siteHost)
    return 0
  const host = candidateHost(candidate.path)
  return host === null || host === siteHost ? 0 : 1
}

function sitemapBasename(path: string): string {
  const pathname = URL.parse(path)?.pathname ?? path
  return (pathname.split('/').filter(Boolean).at(-1) ?? path).toLowerCase()
}

function isSecondaryMediaSitemap(path: string): boolean {
  return SECONDARY_MEDIA_SITEMAP_RE.test(sitemapBasename(path))
}

function canonicalNameRank(path: string): number {
  const name = sitemapBasename(path)
  if (name === 'sitemap-index.xml' || name === 'sitemap_index.xml')
    return 0
  if (name === 'sitemap.xml')
    return 1
  if (name.includes('index'))
    return 2
  return 3
}

function severityRank(candidate: DefaultSitemapCandidate): number {
  if ((candidate.errors ?? 0) > 0 || Boolean(candidate.lastError))
    return 0
  if ((candidate.warnings ?? 0) > 0 || Boolean(candidate.isPending))
    return 1
  return 2
}

/**
 * Healthy-sitemap tier (lower wins):
 * 0 = populated primary sitemap index (`urlCount > 0`, `isIndex`, non-media)
 * 1 = populated primary web leaf sitemap (`urlCount > 0`, leaf, non-media)
 * 2 = populated secondary media/news index
 * 3 = populated secondary media/news leaf sitemap
 * 4 = empty primary sitemap index (`urlCount === 0`, `isIndex`, non-media)
 * 5 = empty primary leaf sitemap
 * 6 = empty secondary media/news index
 * 7 = empty secondary media/news leaf sitemap
 */
function healthyTier(candidate: DefaultSitemapCandidate): number {
  const hasUrls = (candidate.urlCount || 0) > 0
  const isMedia = isSecondaryMediaSitemap(candidate.path)
  const isIndex = Boolean(candidate.isIndex)
  return (hasUrls ? 0 : 4) + (isMedia ? 2 : 0) + (isIndex ? 0 : 1)
}

export function compareDefaultSitemapCandidates(
  left: DefaultSitemapCandidate,
  right: DefaultSitemapCandidate,
  options?: SelectDefaultSitemapOptions,
): number {
  const effectiveSiteHost = normalizeSitemapHost(options?.siteHost)

  const droppedDiff = Number(left.feed?._tag === 'dropped') - Number(right.feed?._tag === 'dropped')
  if (droppedDiff !== 0)
    return droppedDiff

  const hostDiff = hostMatchRank(left, effectiveSiteHost) - hostMatchRank(right, effectiveSiteHost)
  if (hostDiff !== 0)
    return hostDiff

  const leftSeverity = severityRank(left)
  const rightSeverity = severityRank(right)
  const severityDiff = leftSeverity - rightSeverity
  if (severityDiff !== 0)
    return severityDiff

  if (leftSeverity === 0) {
    const errorDiff = (right.errors ?? 0) - (left.errors ?? 0)
    if (errorDiff !== 0)
      return errorDiff
    const fetchErrorDiff = Number(Boolean(right.lastError)) - Number(Boolean(left.lastError))
    if (fetchErrorDiff !== 0)
      return fetchErrorDiff
  }
  if (leftSeverity <= 1) {
    const warningDiff = (right.warnings ?? 0) - (left.warnings ?? 0)
    if (warningDiff !== 0)
      return warningDiff
  }

  const tierDiff = healthyTier(left) - healthyTier(right)
  if (tierDiff !== 0)
    return tierDiff

  const nameDiff = canonicalNameRank(left.path) - canonicalNameRank(right.path)
  if (nameDiff !== 0)
    return nameDiff

  const countDiff = (right.urlCount || 0) - (left.urlCount || 0)
  if (countDiff !== 0)
    return countDiff

  return left.path.length - right.path.length || left.path.localeCompare(right.path, 'en-US')
}

/**
 * Select the default sitemap path when the user has not explicitly picked one.
 * Returns `null` when the list is empty.
 */
export function selectDefaultSitemapPath(
  sitemaps: readonly DefaultSitemapCandidate[],
  options?: SelectDefaultSitemapOptions,
): string | null {
  if (!sitemaps.length)
    return null

  const ranked = [...sitemaps].sort((left, right) => compareDefaultSitemapCandidates(left, right, options))
  return ranked[0]?.path ?? null
}
