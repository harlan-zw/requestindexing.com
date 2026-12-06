const SITEMAP_ERROR_PREFIX_RE = /^(?:(?:http:(?!\/\/)|load:)\s*)+/i
const SITEMAP_EMPTY_STATUS_TAIL_RE = /(?::\s*<none>|:)\s*$/i
const SITEMAP_DOCUMENT_ERROR_RE = /(?:^|(:\s*))document:\s*(unsupported|html|empty|malformed|invalid_utf8)\b/i
const SITEMAP_ORIGIN_STATUS_RE = /(?:^|(:\s*))HTTP\s+(52[1-6])(?:[:.\s].*)?$/i

const SITEMAP_DOCUMENT_ERROR_LABELS: Record<string, string> = {
  unsupported: 'Unsupported document (not an XML sitemap)',
  html: 'Returned an HTML page instead of an XML sitemap',
  empty: 'Sitemap document is empty',
  malformed: 'Malformed XML sitemap',
  invalid_utf8: 'Sitemap document is not valid UTF-8',
}

const SITEMAP_ORIGIN_STATUS_LABELS: Record<string, string> = {
  521: 'Server refused the connection (HTTP 521)',
  522: 'Connection timed out (HTTP 522)',
  523: 'Server is unreachable (HTTP 523)',
  524: 'Server timed out before responding (HTTP 524)',
  525: 'SSL handshake failed (HTTP 525)',
  526: 'Invalid or expired SSL certificate (HTTP 526)',
}

function formatSitemapErrorSegment(segment: string): string | null {
  let cleaned = segment
    .replace(SITEMAP_ERROR_PREFIX_RE, '')
    .trim()

  while (SITEMAP_EMPTY_STATUS_TAIL_RE.test(cleaned)) {
    cleaned = cleaned.replace(SITEMAP_EMPTY_STATUS_TAIL_RE, '').trim()
  }

  if (!cleaned)
    return null

  cleaned = cleaned.replace(SITEMAP_DOCUMENT_ERROR_RE, (_match, sep: string | undefined, code: string) => {
    const label = SITEMAP_DOCUMENT_ERROR_LABELS[code.toLowerCase()] ?? code
    return `${sep ?? ''}${label}`
  })

  cleaned = cleaned.replace(SITEMAP_ORIGIN_STATUS_RE, (_match, sep: string | undefined, code: string) => {
    const label = SITEMAP_ORIGIN_STATUS_LABELS[code] ?? `HTTP ${code}`
    return `${sep ?? ''}${label}`
  })

  return cleaned || null
}

/**
 * Normalize raw sitemap fetch errors for UI display. Strips transport prefixes
 * (`http:`, `load:`), placeholder `: <none>` tails, and translates internal
 * parser and Worker egress SSL codes (`HTTP 521` to `HTTP 526`) into plain wording.
 */
export function formatSitemapError(error: string | null | undefined): string | null {
  if (!error)
    return null
  const parts = error
    .split(/\s*;\s*/)
    .map(formatSitemapErrorSegment)
    .filter((part): part is string => Boolean(part))
  return parts.length > 0 ? parts.join('; ') : null
}

export interface CrossHostSitemapCandidate {
  path: string
  isIndex?: boolean | null
  urlCount: number
  lastError?: string | null
  feed?: { _tag: string } | null
}

export interface CrossHostSitemapTarget {
  siteHost: string
  targetHost: string
  description: string
}

function normalizeSitemapHost(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  if (!trimmed)
    return null
  const bare = trimmed.replace(/^sc-domain:/i, '')
  const parsed = URL.parse(bare.includes('://') ? bare : `https://${bare}`)
  return parsed?.hostname.toLowerCase().replace(/\.+$/, '') || null
}

function parseSitemapUrlHost(path: string): string | null {
  const parsed = URL.parse(path)
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:'))
    return null
  return parsed.hostname.toLowerCase().replace(/\.+$/, '') || null
}

/**
 * Detect when a Site has zero active in-host sitemap URLs and its active
 * sitemaps point to a single distinct external hostname (for example after a
 * domain redirect or rebrand).
 */
export function detectCrossHostSitemapTarget(input: {
  siteHost?: string | null
  sitemapStatus?: string | null
  sitemaps?: readonly CrossHostSitemapCandidate[] | null
}): CrossHostSitemapTarget | null {
  const siteHost = normalizeSitemapHost(input.siteHost)
  if (!siteHost)
    return null

  const status = input.sitemapStatus ?? null
  if (status === 'failed' || status === 'discovering' || status === 'syncing')
    return null

  const activeSitemaps = (input.sitemaps ?? []).filter(row => row.feed?._tag !== 'dropped')
  if (activeSitemaps.length === 0)
    return null
  if (activeSitemaps.some(row => Boolean(formatSitemapError(row.lastError))))
    return null
  if (activeSitemaps.some(row => (row.urlCount || 0) > 0))
    return null

  const leafSitemaps = activeSitemaps.filter(row => !row.isIndex)
  const primaryRows = leafSitemaps.length > 0 ? leafSitemaps : activeSitemaps
  const primaryHosts = new Set<string>()
  for (const row of primaryRows) {
    const host = parseSitemapUrlHost(row.path)
    if (!host)
      return null
    primaryHosts.add(host)
  }
  if (primaryHosts.size !== 1)
    return null

  const [targetHost] = primaryHosts
  if (!targetHost || targetHost === siteHost)
    return null

  if (leafSitemaps.length > 0) {
    const isSameOrWwwMirror = (a: string, b: string) => a === b || a === `www.${b}` || b === `www.${a}`
    for (const row of activeSitemaps) {
      if (!row.isIndex)
        continue
      const host = parseSitemapUrlHost(row.path)
      if (!host || (!isSameOrWwwMirror(host, siteHost) && !isSameOrWwwMirror(host, targetHost)))
        return null
    }
  }

  return {
    siteHost,
    targetHost,
    description: `These sitemaps belong to ${targetHost} instead of ${siteHost}. If ${siteHost} redirects or moved to ${targetHost}, track indexing on ${targetHost} instead.`,
  }
}
