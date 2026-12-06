/**
 * Canonical ASCII registered host for scope comparisons. The URL parser
 * lowercases the host and converts internationalised (Unicode) hosts to
 * punycode. Leading/trailing whitespace, `sc-domain:` (any case), and
 * trailing DNS root dots are stripped.
 */
export function registeredHost(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed)
    return null
  const input = trimmed.replace(/^sc-domain:/i, '')
  const parsed = URL.parse(/^https?:\/\//i.test(input) ? input : `https://${input}`)
  const host = parsed?.hostname && !parsed.username && !parsed.password
    ? parsed.hostname.toLowerCase().replace(/\.+$/, '')
    : ''
  return host || null
}

/** An authoritative registration must describe the local Site's exact host. */
export function registeredSiteHostMatches(requestedUrl: string, expectedSiteUrl: string): boolean {
  const registered = registeredHost(requestedUrl)
  return registered !== null && registered === registeredHost(expectedSiteUrl)
}

/**
 * Normalize a Search Console property or Site URL so Unicode and punycode IDN
 * spellings share one ASCII host before property matching.
 */
export function normalizeGscPropertyUrl(value: string): string {
  const trimmed = value.trim()
  if (!trimmed)
    return trimmed
  if (/^sc-domain:/i.test(trimmed)) {
    const host = registeredHost(trimmed)
    return host ? `sc-domain:${host}` : trimmed
  }
  const parsed = URL.parse(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`)
  return parsed ? parsed.href : trimmed
}
