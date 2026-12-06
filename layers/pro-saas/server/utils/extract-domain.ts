/**
 * Extract a normalized domain from various URL formats:
 * - Full URLs: https://www.example.com/path → example.com
 * - GSC domain properties: sc-domain:example.com → example.com
 * - Plain domains: www.example.com → example.com
 *
 * Always strips www. prefix and lowercases.
 */
export function extractDomain(url: string): string {
  const trimmed = url.trim()
  const candidate = /^sc-domain:/i.test(trimmed)
    ? `https://${trimmed.replace(/^sc-domain:/i, '')}`
    : /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`

  try {
    const parsed = new URL(candidate)
    return parsed.hostname.replace(/^www\./, '').replace(/\.+$/, '').toLowerCase()
  }
  catch {
    return trimmed.toLowerCase().replace(/^sc-domain:/, '').replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '')
  }
}

/**
 * Extract domain from a site URL, returning null if the URL is falsy or unparseable.
 */
export function extractSiteDomain(siteUrl: string | null | undefined): string | null {
  if (!siteUrl)
    return null
  try {
    return extractDomain(siteUrl)
  }
  catch {
    return null
  }
}
