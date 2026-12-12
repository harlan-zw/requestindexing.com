export const MAX_CLIENT_ERROR_LENGTH = 500
export const MAX_CLIENT_ERRORS = 20

const REDACTED = '[redacted]'

const HTTP_URL_RE = /https?:\/\/[^\s"'<>()[\]]+/gi
const RELATIVE_URL_QUERY_RE = /(^|[\s"'([])(\/[^\s?#"'<>()[\]]*)[?#][^\s"'<>()[\]]+/g
const SECRET_KV_RE = /(["']?)\b([\w-]{0,32}(?:token|secret|password|passwd|api[_-]?key|cookie|authorization))\1(\s*[:=]\s*)(\[redacted\]|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(?:Bearer|Basic)\s+[^\s"',;&)\]}>]+|[^\s"',;&)\]}>]+(?:;\s*[\w.-]+=[^\s"',;&)\]}>]+)*)/gi
const AUTH_SCHEME_RE = /\b(Bearer|Basic)\s+(\[redacted\]|[^\s"',;&)\]}>]+)/gi
const JWT_RE = /(?<![\w-])eyJ[\w-]{4,}\.[\w-]{4,}(?:\.[\w-]+)?(?![\w-])/g
const PREFIXED_TOKEN_RE = /(?<![\w-])(?:gsc|nsp|sk|ghp|gho|ghu|ghs|whsec)_[\w-]{6,}(?![\w-])/gi
const EMAIL_RE = /(?<![\w.%+-])[\w.%+-]{1,64}@[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63}){0,8}\.[a-z]{2,24}(?![a-z0-9-])/gi

/**
 * Removes query strings, fragments, and embedded credentials from a URL string.
 * Leaves plain origin and pathname intact for diagnostics.
 */
export function stripDiagnosticUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed)
    return ''

  if (/^https?:\/\//i.test(trimmed)) {
    if (!trimmed.includes('?') && !trimmed.includes('#') && !trimmed.includes('@'))
      return trimmed
    const withoutQuery = trimmed.split(/[?#]/)[0] ?? ''
    try {
      const parsed = new URL(withoutQuery)
      return `${parsed.origin}${parsed.pathname}`
    }
    catch {
      return withoutQuery.replace(/^(https?:\/\/)[^/@]+@/i, '$1')
    }
  }

  return trimmed.split(/[?#]/)[0] ?? ''
}

/**
 * Strips URL query strings and fragments, then redacts credentials, tokens,
 * and email addresses from diagnostic text.
 */
export function sanitizeClientDiagnosticText(text: string): string {
  if (!text)
    return ''

  return text
    .replace(HTTP_URL_RE, match => stripDiagnosticUrl(match))
    .replace(RELATIVE_URL_QUERY_RE, '$1$2')
    .replace(SECRET_KV_RE, (_match, quote: string, key: string, sep: string) => `${quote}${key}${quote}${sep}${REDACTED}`)
    .replace(AUTH_SCHEME_RE, `$1 ${REDACTED}`)
    .replace(JWT_RE, REDACTED)
    .replace(PREFIXED_TOKEN_RE, REDACTED)
    .replace(EMAIL_RE, REDACTED)
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Sanitizes and bounds a list of client diagnostic strings for storage or email.
 */
export function sanitizeClientErrorEntries(entries: readonly string[] | undefined): string[] | undefined {
  if (entries === undefined)
    return undefined

  return entries
    .slice(0, MAX_CLIENT_ERRORS)
    .map(entry => sanitizeClientDiagnosticText(entry).slice(0, MAX_CLIENT_ERROR_LENGTH).trim())
    .filter(Boolean)
}
