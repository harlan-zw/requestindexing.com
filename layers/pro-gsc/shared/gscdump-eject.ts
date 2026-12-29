/**
 * Pure builders for Request Indexing's `gscdump` CLI (`--mode hosted`) and
 * Hosted MCP (`https://gscdump.com/mcp`) `tools/call` handoff payloads.
 *
 * Per VISION.md, Request Indexing uses gscdump's shared CLI and Hosted MCP
 * server rather than shipping its own. Every command and tool name here matches
 * the shipped `@gscdump/cli` 9.5.0 and `https://gscdump.com/mcp` schemas.
 * Missing required identifiers return `null` so a broken command is never
 * copied (same "absent beats degraded" rule as `design-system`'s `eject-menu.ts`).
 */

export const GSCDUMP_CLI_BIN = 'gscdump'
export const GSCDUMP_MCP_ENDPOINT = 'https://gscdump.com/mcp'

export type GscdumpIndexingUrlFilterStatus = 'indexed' | 'not_indexed' | 'pending'

export type GscdumpEjectTarget
  = | {
    kind: 'indexing-urls'
    siteId: string
    status?: GscdumpIndexingUrlFilterStatus
    search?: string
  }
  | {
    kind: 'url-inspection'
    siteId: string
    url: string
  }
  | {
    kind: 'sitemaps'
    siteId: string
    sitemapUrl?: string
  }
  | {
    kind: 'search-console-pages'
    siteId: string
    startDate?: string
    endDate?: string
    search?: string
  }
  | {
    kind: 'search-console-queries'
    siteId: string
    startDate?: string
    endDate?: string
    search?: string
  }
  | {
    kind: 'search-console-countries'
    siteId: string
    startDate?: string
    endDate?: string
  }
  | {
    kind: 'page-details'
    siteId: string
    url: string
    startDate?: string
    endDate?: string
  }
  | {
    kind: 'query-details'
    siteId: string
    query: string
    startDate?: string
    endDate?: string
  }

export interface GscdumpMcpToolsCallPayload {
  endpoint: typeof GSCDUMP_MCP_ENDPOINT
  method: 'tools/call'
  params: {
    name: string
    arguments: Record<string, unknown>
  }
}

interface CliFlag {
  name: string
  value?: string
}

function clean(value: string | null | undefined): string | null {
  if (typeof value !== 'string')
    return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

/**
 * Quote a CLI argument only when the shell would split or interpret it.
 * Mirrors `@nuxtseo/design-system/app/components/element/eject-menu.ts`.
 */
export function shellArg(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`
}

function renderFlag(flag: CliFlag): string {
  return flag.value === undefined ? `--${flag.name}` : `--${flag.name} ${shellArg(flag.value)}`
}

function composeCli(tokens: readonly string[], flags: ReadonlyArray<CliFlag | null>, positionals: readonly string[] = []): string {
  const renderedFlags = flags
    .filter((entry): entry is CliFlag => entry !== null)
    .map(renderFlag)
  return [
    GSCDUMP_CLI_BIN,
    ...tokens.map(shellArg),
    ...renderedFlags,
    ...positionals.map(shellArg),
    '--json',
  ].join(' ')
}

const CLI_FILTER_OPERATOR_PREFIX = /^(?:[!~]|re:|contains:|eq:)/

function exactCliFilterValue(value: string): string {
  return CLI_FILTER_OPERATOR_PREFIX.test(value) ? `eq:${value}` : value
}

function dateFlags(startDate?: string, endDate?: string): Array<CliFlag | null> {
  const start = clean(startDate)
  const end = clean(endDate)
  return [
    start ? { name: 'start', value: start } : null,
    end ? { name: 'end', value: end } : null,
  ]
}

/**
 * Build a runnable `gscdump` CLI command in Hosted mode (`--mode hosted`),
 * or `null` when required identifiers are missing.
 */
export function buildGscdumpCliCommand(target: GscdumpEjectTarget): string | null {
  const siteId = clean(target.siteId)
  if (!siteId)
    return null

  const hostedFlags: CliFlag[] = [
    { name: 'mode', value: 'hosted' },
    { name: 'site', value: siteId },
  ]

  switch (target.kind) {
    case 'indexing-urls': {
      const search = clean(target.search)
      return composeCli(['indexing', 'urls'], [
        ...hostedFlags,
        target.status ? { name: 'status', value: target.status } : null,
        search ? { name: 'search', value: search } : null,
      ])
    }
    case 'url-inspection': {
      const url = clean(target.url)
      if (!url)
        return null
      return composeCli(['indexing', 'urls'], [
        ...hostedFlags,
        { name: 'search', value: url },
      ])
    }
    case 'sitemaps': {
      const sitemapUrl = clean(target.sitemapUrl)
      if (sitemapUrl)
        return composeCli(['sitemaps', 'inspect'], hostedFlags, [sitemapUrl])
      return composeCli(['sitemaps', 'current'], hostedFlags)
    }
    case 'search-console-pages': {
      const search = clean(target.search)
      return composeCli(['query'], [
        ...hostedFlags,
        { name: 'dimensions', value: 'page' },
        ...dateFlags(target.startDate, target.endDate),
        search ? { name: 'page', value: `~${search}` } : null,
      ])
    }
    case 'search-console-queries': {
      const search = clean(target.search)
      return composeCli(['query'], [
        ...hostedFlags,
        { name: 'dimensions', value: 'query' },
        ...dateFlags(target.startDate, target.endDate),
        search ? { name: 'query', value: `~${search}` } : null,
      ])
    }
    case 'search-console-countries': {
      return composeCli(['query'], [
        ...hostedFlags,
        { name: 'dimensions', value: 'country' },
        ...dateFlags(target.startDate, target.endDate),
      ])
    }
    case 'page-details': {
      const url = clean(target.url)
      if (!url)
        return null
      return composeCli(['query'], [
        ...hostedFlags,
        { name: 'dimensions', value: 'query' },
        ...dateFlags(target.startDate, target.endDate),
        { name: 'page', value: exactCliFilterValue(url) },
      ])
    }
    case 'query-details': {
      const query = clean(target.query)
      if (!query)
        return null
      return composeCli(['query'], [
        ...hostedFlags,
        { name: 'dimensions', value: 'page' },
        ...dateFlags(target.startDate, target.endDate),
        { name: 'query', value: exactCliFilterValue(query) },
      ])
    }
  }
}

/**
 * Build a structured Hosted MCP `tools/call` payload for `https://gscdump.com/mcp`,
 * or `null` when required identifiers are missing.
 */
export function buildGscdumpMcpCall(target: GscdumpEjectTarget): GscdumpMcpToolsCallPayload | null {
  const siteId = clean(target.siteId)
  if (!siteId)
    return null

  const call = (name: string, args: Record<string, unknown>): GscdumpMcpToolsCallPayload => ({
    endpoint: GSCDUMP_MCP_ENDPOINT,
    method: 'tools/call',
    params: { name, arguments: args },
  })

  switch (target.kind) {
    case 'indexing-urls': {
      const search = clean(target.search)
      return call('get-indexing-urls', {
        siteUrl: siteId,
        ...(target.status ? { status: target.status } : {}),
        ...(search ? { search } : {}),
      })
    }
    case 'url-inspection': {
      const url = clean(target.url)
      if (!url)
        return null
      return call('get-url-inspection', {
        siteUrl: siteId,
        url,
      })
    }
    case 'sitemaps': {
      const sitemapUrl = clean(target.sitemapUrl)
      if (sitemapUrl) {
        return call('inspect-sitemap', {
          siteUrl: siteId,
          searchEngine: 'google',
          url: sitemapUrl,
        })
      }
      return call('list-sitemaps', { siteUrl: siteId })
    }
    case 'search-console-pages': {
      const startDate = clean(target.startDate)
      const endDate = clean(target.endDate)
      const search = clean(target.search)
      return call('get-pages', {
        siteUrl: siteId,
        ...(startDate ? { startDate } : {}),
        ...(endDate ? { endDate } : {}),
        ...(search ? { filters: [{ dimension: 'page', operator: 'contains', expression: search }] } : {}),
      })
    }
    case 'search-console-queries': {
      const startDate = clean(target.startDate)
      const endDate = clean(target.endDate)
      const search = clean(target.search)
      return call('get-keywords', {
        siteUrl: siteId,
        ...(startDate ? { startDate } : {}),
        ...(endDate ? { endDate } : {}),
        ...(search ? { filters: [{ dimension: 'query', operator: 'contains', expression: search }] } : {}),
      })
    }
    case 'search-console-countries': {
      const startDate = clean(target.startDate)
      const endDate = clean(target.endDate)
      return call('get-countries', {
        siteUrl: siteId,
        ...(startDate ? { startDate } : {}),
        ...(endDate ? { endDate } : {}),
      })
    }
    case 'page-details': {
      const url = clean(target.url)
      if (!url)
        return null
      const startDate = clean(target.startDate)
      const endDate = clean(target.endDate)
      return call('get-page-details', {
        siteUrl: siteId,
        url,
        ...(startDate ? { startDate } : {}),
        ...(endDate ? { endDate } : {}),
      })
    }
    case 'query-details': {
      const query = clean(target.query)
      if (!query)
        return null
      const startDate = clean(target.startDate)
      const endDate = clean(target.endDate)
      return call('get-keyword-details', {
        siteUrl: siteId,
        keyword: query,
        ...(startDate ? { startDate } : {}),
        ...(endDate ? { endDate } : {}),
      })
    }
  }
}

/** Format a Hosted MCP `tools/call` payload as pretty JSON for clipboard copy. */
export function serializeGscdumpMcpPayload(target: GscdumpEjectTarget): string | null {
  const payload = buildGscdumpMcpCall(target)
  return payload ? JSON.stringify(payload, null, 2) : null
}
