import type { GscdumpSitemapChangesResponse } from '@gscdump/contracts'

export interface IndexNowVerificationDiagnostic {
  readonly httpStatus: number | null
  readonly redirectTo: string | null
  readonly contentType: string | null
}

export interface IndexNowUnsupportedHostNotice {
  readonly title: string
  readonly detail: string
}

export interface IndexNowVerificationFailure {
  readonly title: string
  readonly detail: string
  readonly observed: string | null
  readonly suggestedHost: string | null
}

const BLOGGER_HOST_RE = /\.blogspot\.[a-z.]{2,}$/i

/** Detect hosted platforms that cannot serve root static `.txt` key files. */
export function detectUnsupportedIndexNowHost(host: string): IndexNowUnsupportedHostNotice | null {
  if (BLOGGER_HOST_RE.test(host.trim())) {
    return {
      title: 'Blogger hosts cannot serve root key files',
      detail: 'Blogger (blogspot.com) does not allow hosting a plain-text file at the site root, so IndexNow verification cannot pass on this host.',
    }
  }
  return null
}

export function extractIndexNowDiagnostic(connection: unknown): IndexNowVerificationDiagnostic | null {
  if (!connection || typeof connection !== 'object' || !('diagnostic' in connection))
    return null
  const raw = (connection as { diagnostic?: unknown }).diagnostic
  if (!raw || typeof raw !== 'object')
    return null
  const obj = raw as Record<string, unknown>
  return {
    httpStatus: typeof obj.httpStatus === 'number' ? obj.httpStatus : null,
    redirectTo: typeof obj.redirectTo === 'string' ? obj.redirectTo : null,
    contentType: typeof obj.contentType === 'string' ? obj.contentType : null,
  }
}

export function formatIndexNowDiagnostic(diagnostic: IndexNowVerificationDiagnostic | null | undefined): string | null {
  if (!diagnostic)
    return null
  const parts: string[] = []
  if (diagnostic.httpStatus != null)
    parts.push(`HTTP ${diagnostic.httpStatus}`)
  if (diagnostic.redirectTo)
    parts.push(`-> ${diagnostic.redirectTo}`)
  else if (diagnostic.contentType)
    parts.push(`(${diagnostic.contentType})`)
  return parts.length ? parts.join(' ') : null
}

export function describeIndexNowVerificationFailure(
  reason: string | null | undefined,
  host: string,
  diagnostic?: IndexNowVerificationDiagnostic | null,
): IndexNowVerificationFailure | null {
  if (!reason)
    return null
  const observed = formatIndexNowDiagnostic(diagnostic)
  const lowerHost = host.toLowerCase()
  switch (reason) {
    case 'key-file-redirected-www': {
      const target = lowerHost.startsWith('www.') ? null : `www.${lowerHost}`
      return {
        title: target ? `This URL redirects to ${target}` : 'Key file URL redirected to www',
        detail: target
          ? `IndexNow checks the exact host without following redirects. Switch IndexNow to ${target}, or serve the key file on ${host} directly.`
          : 'IndexNow checks the exact host without following redirects. Serve the key file without redirecting.',
        observed,
        suggestedHost: target,
      }
    }
    case 'key-file-redirected-apex': {
      const target = lowerHost.startsWith('www.') ? lowerHost.slice(4) : null
      return {
        title: target ? `This URL redirects to ${target}` : 'Key file URL redirected to apex',
        detail: target
          ? `IndexNow checks the exact host without following redirects. Switch IndexNow to ${target}, or serve the key file on ${host} directly.`
          : 'IndexNow checks the exact host without following redirects. Serve the key file without redirecting.',
        observed,
        suggestedHost: target,
      }
    }
    case 'key-file-redirected':
      return {
        title: 'Key file URL redirected',
        detail: 'IndexNow requires HTTP 200 on the exact host with no redirect. Serve the file directly without redirecting.',
        observed,
        suggestedHost: null,
      }
    case 'key-file-not-found':
      return {
        title: 'Key file not found (HTTP 404)',
        detail: 'Confirm the file is deployed to your site root (such as public/<key>.txt) and opens directly in a browser, then verify again.',
        observed,
        suggestedHost: null,
      }
    case 'key-file-blocked':
      return {
        title: 'Verification request blocked',
        detail: 'Your firewall or host (such as Cloudflare WAF) blocked verification. Allow public GET requests to this key file URL, then verify again.',
        observed,
        suggestedHost: null,
      }
    case 'key-file-html':
      return {
        title: 'URL returned HTML instead of plain text',
        detail: 'Your site returned an HTML page (usually a 404 or SPA fallback). Serve only the raw key with Content-Type: text/plain.',
        observed,
        suggestedHost: null,
      }
    case 'key-file-server-error':
      return {
        title: 'Site returned a server error',
        detail: 'Your host answered with a 5xx error while checking the key file. Retry once the site responds normally.',
        observed,
        suggestedHost: null,
      }
    case 'key-file-unavailable':
      return {
        title: 'Key file is unavailable',
        detail: 'Publish it at the key location without redirects, then verify again.',
        observed,
        suggestedHost: null,
      }
    case 'key-file-empty':
      return {
        title: 'Key file is empty',
        detail: 'Add your key to the file, then verify again.',
        observed,
        suggestedHost: null,
      }
    case 'key-file-too-large':
      return {
        title: 'Key file contains too much data',
        detail: 'Keep only your key, then verify again.',
        observed,
        suggestedHost: null,
      }
    case 'key-file-mismatch':
      return {
        title: 'The key file does not match your saved key',
        detail: 'Replace its contents, then verify again.',
        observed,
        suggestedHost: null,
      }
    case 'key-file-unreachable':
      return {
        title: 'Key file could not be reached',
        detail: 'Check its public access, then verify again.',
        observed,
        suggestedHost: null,
      }
    case 'key-unavailable':
      return {
        title: 'Saved key could not be read',
        detail: 'Save your key again, then verify it.',
        observed,
        suggestedHost: null,
      }
    case 'invalid-key':
      return {
        title: 'IndexNow rejected the key',
        detail: 'Check the key file, then verify it again.',
        observed,
        suggestedHost: null,
      }
    case 'invalid-key-location':
      return {
        title: 'Invalid key location',
        detail: 'The key location must use HTTPS on this host. Check its address, then save the key.',
        observed,
        suggestedHost: null,
      }
    default:
      return {
        title: 'Key file verification failed',
        detail: 'Check the published key file, then verify again.',
        observed,
        suggestedHost: null,
      }
  }
}

export function decodeIndexNowKeyFilename(location: URL): string | null {
  const segment = location.pathname.split('/').at(-1)
  if (!segment)
    return null
  try {
    const name = decodeURIComponent(segment)
    // Encoded path separators and unsafe local names can still be served by a URL route.
    const safe = name.trim() === name && !name.endsWith('.') && !/[<>:"/\\|?*]/.test(name)
      && !Array.from(name).some(character => character.charCodeAt(0) < 32)
    return safe ? name : null
  }
  catch {
    // The URL parser accepts percent escapes that cannot be decoded as UTF-8.
    return null
  }
}

export interface IndexNowAgentPromptInput {
  readonly host: string
  readonly address: string
  readonly filename?: string | null
  readonly key?: string | null
  readonly requiresRouteHelp?: boolean
  readonly failureReason?: string | null
  readonly diagnostic?: IndexNowVerificationDiagnostic | null
}

/**
 * Builds a copy-ready setup prompt for a coding agent (Claude Code, Cursor,
 * Codex, etc.) so the user can delegate IndexNow key-file setup in one paste.
 */
export function buildIndexNowAgentPrompt(input: IndexNowAgentPromptInput): string {
  const pathname = URL.parse(input.address)?.pathname ?? `/${input.filename ?? 'indexnow-key.txt'}`
  const failure = describeIndexNowVerificationFailure(input.failureReason, input.host, input.diagnostic)
  const failureLine = failure
    ? `Last verification check failed: ${failure.title}${failure.observed ? ` (${failure.observed})` : ''}. ${failure.detail}`
    : null

  if (input.key) {
    const placement = input.requiresRouteHelp || !input.filename
      ? `Add a route that serves this key as UTF-8 plain text (Content-Type: text/plain; charset=utf-8) at ${pathname}.`
      : `In Nuxt, Vite, Next.js, or Astro, save it at public/${input.filename} so it is served at ${pathname}.`
    return [
      `Set up IndexNow key verification for ${input.host}.`,
      ...(failureLine ? ['', failureLine] : []),
      '',
      `1. Serve a UTF-8 plain-text file at ${input.address} (HTTP 200, no redirect) containing only this key (no HTML, quotes, or extra lines):`,
      input.key,
      `2. ${placement}`,
      '3. Deploy the change and verify the live response without following redirects:',
      `curl -i -sS ${input.address}`,
      '4. Confirm HTTP 200 and that the body matches the key exactly, then return to Request Indexing to verify the key file.',
    ].join('\n')
  }

  return [
    `Fix IndexNow key verification for ${input.host}.`,
    ...(failureLine ? ['', failureLine] : []),
    '',
    `1. Serve a UTF-8 plain-text file (HTTP 200, no redirect, Content-Type: text/plain; charset=utf-8) at ${input.address}.`,
    '2. The file must contain only the exact IndexNow key saved for this Site (no HTML, quotes, or extra lines).',
    '3. Deploy the change and verify the live response without following redirects:',
    `curl -i -sS ${input.address}`,
    '4. Return to Request Indexing and click "Verify key".',
  ].join('\n')
}

export interface IndexNowChangedUrlSampleItem {
  readonly url: string
  readonly path: string
  readonly kind: 'added' | 'removed'
  readonly timestamp: number
}

function formatSamplePath(url: string): string {
  const parsed = URL.parse(url)
  if (!parsed)
    return url
  return `${parsed.pathname || '/'}${parsed.search}`
}

export interface IndexNowChangedUrlSample {
  readonly items: readonly IndexNowChangedUrlSampleItem[]
  readonly totalChanged: number
  readonly days: number
  readonly hasMore: boolean
}

/**
 * Selects a newest-first sample of recently changed sitemap URLs to illustrate
 * what IndexNow Automatic sending would notify search engines about.
 */
export function indexNowChangedUrlSample(
  changes: GscdumpSitemapChangesResponse | null | undefined,
  options: { readonly limit?: number, readonly days?: number } = {},
): IndexNowChangedUrlSample | null {
  if (!changes)
    return null
  const limit = Math.max(1, options.limit ?? 3)
  const combined: IndexNowChangedUrlSampleItem[] = [
    ...changes.added.map(item => ({ url: item.url, path: formatSamplePath(item.url), kind: 'added' as const, timestamp: item.firstSeenAt })),
    ...changes.removed.map(item => ({ url: item.url, path: formatSamplePath(item.url), kind: 'removed' as const, timestamp: item.removedAt })),
  ].sort((left, right) => right.timestamp - left.timestamp)

  const seen = new Set<string>()
  const deduped: IndexNowChangedUrlSampleItem[] = []
  for (const item of combined) {
    if (seen.has(item.url))
      continue
    seen.add(item.url)
    deduped.push(item)
  }

  if (!deduped.length)
    return null

  const items = deduped.slice(0, limit)
  const summary = changes.summary
  const summaryTotal = summary ? summary.totalAdded + summary.totalRemoved + summary.totalUpdated : deduped.length
  const totalChanged = Math.max(deduped.length, summaryTotal)

  return {
    items,
    totalChanged,
    days: summary?.period.days ?? options.days ?? 30,
    hasMore: totalChanged > items.length,
  }
}
