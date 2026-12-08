// Maps gscdump v1 browser proxy URLs away from ad-blocker and privacy-filter
// trigger segments (`_gscdump`, `partner`, `analytics`, `diagnostics`,
// `realtime`). Both directions are strict, closed tables so the server route
// can never become a generic passthrough.

export const GSCDUMP_V1_LEGACY_API_ROOT = '/api/_gscdump'
export const GSCDUMP_V1_BROWSER_API_ROOT = '/api/pro/gsc'

const SURFACE_TO_BROWSER: Readonly<Record<string, string>> = {
  partner: 'site',
  analytics: 'search',
  realtime: 'live',
}

const BROWSER_TO_SURFACE: Readonly<Record<string, string>> = {
  site: 'partner',
  search: 'analytics',
  live: 'realtime',
}

interface PathSegmentAlias {
  readonly surface: string
  readonly canonical: RegExp
  readonly toBrowser: (path: string) => string
  readonly browser: RegExp
  readonly toCanonical: (path: string) => string
}

const PATH_ALIASES: readonly PathSegmentAlias[] = [
  {
    surface: 'partner',
    canonical: /^(sites\/[^/]+\/indexing)\/diagnostics$/,
    toBrowser: path => path.replace(/^(sites\/[^/]+\/indexing)\/diagnostics$/, '$1/overview'),
    browser: /^(sites\/[^/]+\/indexing)\/overview$/,
    toCanonical: path => path.replace(/^(sites\/[^/]+\/indexing)\/overview$/, '$1/diagnostics'),
  },
  {
    surface: 'partner',
    canonical: /^(sites\/[^/]+)\/analytics\/coverage$/,
    toBrowser: path => path.replace(/^(sites\/[^/]+)\/analytics\/coverage$/, '$1/search/coverage'),
    browser: /^(sites\/[^/]+)\/search\/coverage$/,
    toCanonical: path => path.replace(/^(sites\/[^/]+)\/search\/coverage$/, '$1/analytics/coverage'),
  },
]

const LEGACY_PROXY_PATH_PREFIX = /^\/api\/_gscdump\/([^/]+)\/v1\/(.*)$/

/**
 * Rewrite a same-origin `/api/_gscdump/{surface}/v1/{path}` URL produced by
 * `@gscdump/sdk` into its neutral first-party `/api/pro/gsc/...` equivalent.
 * Non-matching URLs pass through unchanged.
 */
export function toBrowserGscdumpUrl(input: string): string {
  const queryIndex = input.indexOf('?')
  const pathname = queryIndex === -1 ? input : input.slice(0, queryIndex)
  const suffix = queryIndex === -1 ? '' : input.slice(queryIndex)
  const match = LEGACY_PROXY_PATH_PREFIX.exec(pathname)
  if (!match)
    return input
  const [, surface, path] = match
  if (!surface || path === undefined)
    return input
  const browserSurface = SURFACE_TO_BROWSER[surface]
  if (!browserSurface)
    return input
  let browserPath = path
  for (const alias of PATH_ALIASES) {
    if (alias.surface === surface && alias.canonical.test(browserPath)) {
      browserPath = alias.toBrowser(browserPath)
      break
    }
  }
  return `${GSCDUMP_V1_BROWSER_API_ROOT}/${browserSurface}/v1/${browserPath}${suffix}`
}

/**
 * Translate a neutral `/api/pro/gsc/{surface}/v1/{path}` route back to the
 * canonical gscdump v1 `{ surface, path }` pair. Unknown surfaces return null.
 */
export function fromBrowserGscdumpRoute(
  browserSurface: string,
  browserPath: string,
): { surface: string, path: string } | null {
  const surface = BROWSER_TO_SURFACE[browserSurface]
  if (!surface)
    return null
  let path = browserPath
  for (const alias of PATH_ALIASES) {
    if (alias.surface === surface && alias.browser.test(path)) {
      path = alias.toCanonical(path)
      break
    }
  }
  return { surface, path }
}
