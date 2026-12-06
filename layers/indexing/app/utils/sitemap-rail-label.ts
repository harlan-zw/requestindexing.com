interface ParsedSitemapPath {
  readonly path: string
  readonly host: string | null
  readonly baseName: string
  readonly shortName: string
  readonly relativePath: string
  readonly withoutProtocol: string
}

function parseSitemapPath(path: string): ParsedSitemapPath {
  const parsed = URL.parse(path)
  const host = parsed ? parsed.host.toLowerCase() : null
  const queryIndex = path.indexOf('?')
  const pathname = parsed ? parsed.pathname : (queryIndex === -1 ? path : path.slice(0, queryIndex))
  const search = parsed ? parsed.search : (queryIndex === -1 ? '' : path.slice(queryIndex))

  const segment = pathname.split('/').filter(Boolean).at(-1)
  const baseName = segment || (search ? '/' : path)
  const shortName = segment ? `${segment}${search}` : (search ? `/${search}` : path)

  const trimmedPath = pathname.replace(/^\/+/, '')
  const withoutProtocol = path.replace(/^https?:\/\//i, '')
  const relativePath = trimmedPath ? `${trimmedPath}${search}` : (search ? `/${search}` : withoutProtocol)

  return {
    path,
    host,
    baseName,
    shortName,
    relativePath,
    withoutProtocol,
  }
}

/**
 * Compute distinct rail labels for a Site's sitemaps.
 *
 * - Keeps the short filename (plus query string) when unique on a single host.
 * - Disambiguates colliding filenames on the same host by relative path.
 * - Disambiguates colliding filenames across subdomains/hosts by host + path
 *   (preserving query strings, e.g. `alpha.example/sitemap.xml?purge1`).
 * - Falls back to the full URL when even protocol differs (`http://` vs `https://`).
 */
export function buildSitemapRailLabels(paths: readonly string[]): Map<string, string> {
  const uniquePaths = [...new Set(paths)]
  const parsed = uniquePaths.map(parseSitemapPath)
  const byBaseName = new Map<string, ParsedSitemapPath[]>()

  for (const item of parsed) {
    const group = byBaseName.get(item.baseName)
    if (group)
      group.push(item)
    else
      byBaseName.set(item.baseName, [item])
  }

  const labels = new Map<string, string>()

  for (const group of byBaseName.values()) {
    const distinctHosts = new Set(group.map(item => item.host))
    const spansMultipleHosts = distinctHosts.size > 1

    const shortCounts = new Map<string, number>()
    const relativeCounts = new Map<string, number>()
    const withoutProtocolCounts = new Map<string, number>()
    for (const item of group) {
      shortCounts.set(item.shortName, (shortCounts.get(item.shortName) ?? 0) + 1)
      relativeCounts.set(item.relativePath, (relativeCounts.get(item.relativePath) ?? 0) + 1)
      withoutProtocolCounts.set(item.withoutProtocol, (withoutProtocolCounts.get(item.withoutProtocol) ?? 0) + 1)
    }

    for (const item of group) {
      if (spansMultipleHosts) {
        labels.set(
          item.path,
          (withoutProtocolCounts.get(item.withoutProtocol) ?? 0) > 1 ? item.path : item.withoutProtocol,
        )
        continue
      }

      if ((shortCounts.get(item.shortName) ?? 0) <= 1) {
        labels.set(item.path, item.shortName)
        continue
      }

      if ((relativeCounts.get(item.relativePath) ?? 0) <= 1) {
        labels.set(item.path, item.relativePath)
        continue
      }

      labels.set(
        item.path,
        (withoutProtocolCounts.get(item.withoutProtocol) ?? 0) > 1 ? item.path : item.withoutProtocol,
      )
    }
  }

  return labels
}
