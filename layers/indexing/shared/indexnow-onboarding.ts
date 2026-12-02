import type { GscdumpSitemapChangesResponse } from '@gscdump/contracts'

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
}

/**
 * Builds a copy-ready setup prompt for a coding agent (Claude Code, Cursor,
 * Codex, etc.) so the user can delegate IndexNow key-file setup in one paste.
 */
export function buildIndexNowAgentPrompt(input: IndexNowAgentPromptInput): string {
  const pathname = URL.parse(input.address)?.pathname ?? `/${input.filename ?? 'indexnow-key.txt'}`
  if (input.key) {
    const placement = input.requiresRouteHelp || !input.filename
      ? `Add a route that serves this key as UTF-8 plain text (Content-Type: text/plain; charset=utf-8) at ${pathname}.`
      : `In Nuxt, Vite, Next.js, or Astro, save it at public/${input.filename} so it is served at ${pathname}.`
    return [
      `Set up IndexNow key verification for ${input.host}.`,
      '',
      `1. Serve a UTF-8 plain-text file at ${input.address} containing only this key (no HTML, quotes, or extra lines):`,
      input.key,
      `2. ${placement}`,
      '3. Deploy the change and verify the live response:',
      `curl -fsSL ${input.address}`,
      '4. Confirm the output matches the key exactly, then return to Request Indexing to verify the key file.',
    ].join('\n')
  }

  return [
    `Verify the IndexNow key file for ${input.host}.`,
    '',
    `1. Serve a UTF-8 plain-text file (Content-Type: text/plain; charset=utf-8) at ${input.address}.`,
    '2. The file must contain only the exact IndexNow key saved for this Site (no HTML, quotes, or extra lines).',
    '3. Deploy the change and verify the live response:',
    `curl -fsSL ${input.address}`,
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
