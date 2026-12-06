function decodeSegment(segment: string): string {
  if (!segment.includes('%'))
    return segment
  try {
    return decodeURIComponent(segment)
  }
  catch {
    return segment
  }
}

/**
 * Safely decode percent-encoded UTF-8 sequences for human-readable UI display.
 * Keeps malformed percent escapes (such as `%ZZ`) intact instead of throwing,
 * and falls back to segment-level decoding so one bad escape does not obscure
 * sibling UTF-8 path segments.
 */
export function decodeDisplayPath(value: string): string {
  if (!value.includes('%'))
    return value
  try {
    return decodeURIComponent(value)
  }
  catch {
    return value.split('/').map(decodeSegment).join('/')
  }
}

/**
 * Format a URL into a readable path for sitemap change lists. Returns the
 * decoded pathname when non-root, and falls back to the decoded URL when the
 * URL is root `/` or cannot be parsed.
 */
export function formatSitemapChangePath(url: string): string {
  const parsed = URL.parse(url)
  if (!parsed)
    return decodeDisplayPath(url)
  const pathname = parsed.pathname || '/'
  if (pathname === '/')
    return url
  return decodeDisplayPath(pathname)
}
