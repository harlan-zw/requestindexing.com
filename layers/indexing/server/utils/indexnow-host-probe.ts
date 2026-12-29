import type { IndexNowHostHint, IndexNowWordPressPlugin } from '#layers/indexing/shared/indexnow-onboarding'
import { assertPublicUrl, publicFetch } from '~~/server/utils/public-fetch'
import { logWarn } from '~~/shared/logging'
import { detectWordPressSitemaps } from '#layers/indexing/shared/indexnow-onboarding'

const PROBE_TIMEOUT_MS = 3_000
const MAX_SNIFF_BYTES = 65_536
const MAX_REDIRECT_HOPS = 3
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

export type IndexNowHostProbeFetch = (
  url: string,
  init: { method: 'GET', redirect: 'manual', signal: AbortSignal },
) => Promise<Response>

const WIX_META_RE = /<meta[^>]+name=["']generator["'][^>]+content=["'][^"']*wix\.com/i
const WIX_META_REV_RE = /<meta[^>]+content=["'][^"']*wix\.com[^>]+name=["']generator["']/i
const BLOGGER_META_RE = /<meta[^>]+(?:name=["']generator["'][^>]+content=["']blogger["']|content=["']blogger["'][^>]+name=["']generator["'])/i
const CANVA_META_RE = /<meta[^>]+(?:name=["']generator["'][^>]+content=["'][^"']*canva|content=["'][^"']*canva[^>]+name=["']generator["'])/i
const CANVA_STATIC_RE = /static\.canva\.com/i
const SQUARESPACE_META_RE = /<meta[^>]+(?:name=["']generator["'][^>]+content=["']Squarespace|content=["']Squarespace[^>]+name=["']generator["'])/i
const SQUARESPACE_CONTEXT_RE = /\bStatic\.SQUARESPACE_CONTEXT\b/

// WordPress core with no known SEO plugin: its generator tag, or theme and core
// assets in an href or src. Prose that names WordPress does not match.
const WORDPRESS_META_RE = /<meta[^>]+(?:name=["']generator["'][^>]+content=["']WordPress|content=["']WordPress[^>]+name=["']generator["'])/i
const WORDPRESS_ASSET_RE = /\b(?:href|src)=["'][^"']*\/wp-(?:content|includes)\//i

const WORDPRESS_PLUGIN_SIGNATURES: ReadonlyArray<{ readonly plugin: IndexNowWordPressPlugin, readonly pattern: RegExp }> = [
  { plugin: 'aioseo', pattern: /All in One SEO|\baioseo-/i },
  { plugin: 'rank-math', pattern: /Search Engine Optimization by Rank Math|\brank-math-schema\b/i },
  { plugin: 'yoast', pattern: /optimized with the Yoast SEO|\byoast-schema-graph\b/i },
]

function isPublicTarget(url: string): boolean {
  try {
    assertPublicUrl(url)
    return true
  }
  catch {
    return false
  }
}

function isIgnorableProbeError(error: unknown): boolean {
  if (error instanceof TypeError || error instanceof DOMException)
    return true
  if (error instanceof Error) {
    const tagged = error as { statusCode?: unknown, code?: unknown }
    if (tagged.statusCode === 422 || tagged.code === 'PUBLIC_EGRESS_UNAVAILABLE')
      return true
    if (error.message.includes('Public egress requires a tagged Cloudflare production deployment'))
      return true
    if (typeof tagged.code === 'string' && /^(?:E(?:CONN|TIMEDOUT|HOST|NET|NOTFOUND|AI_AGAIN|PIPE)|ERR_TLS_|DEPTH_ZERO_|UNABLE_TO_VERIFY_|CERT_)/.test(tagged.code))
      return true
  }
  return false
}

function normalizeHost(raw: string): string | null {
  const stripped = raw
    .trim()
    .replace(/^sc-domain:/i, '')
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .toLowerCase()
    .replace(/\.$/, '')
  if (!stripped)
    return null
  const parsed = URL.parse(`https://${stripped}/`)
  if (!parsed || parsed.port || parsed.username || parsed.password)
    return null
  return parsed.hostname.toLowerCase()
}

async function readHeadSample(response: Response): Promise<string> {
  const reader = response.body?.getReader()
  if (!reader)
    return (await response.text()).slice(0, MAX_SNIFF_BYTES)
  const decoder = new TextDecoder()
  let result = ''
  let bytes = 0
  try {
    while (bytes < MAX_SNIFF_BYTES) {
      const { done, value } = await reader.read()
      if (done || !value)
        break
      bytes += value.byteLength
      result += decoder.decode(value, { stream: true })
    }
  }
  finally {
    await reader.cancel().catch(() => {
      // Closing a partial stream after reading our sniff budget is expected.
    })
  }
  return result.slice(0, MAX_SNIFF_BYTES)
}

/**
 * Advisory single-request probe for custom-domain host platforms that change
 * IndexNow setup (Wix, Canva Websites, Blogger, Shopify, Squarespace, or WordPress). A WordPress SEO
 * plugin match names the plugin, because it may already manage an IndexNow key.
 */
export async function probeIndexNowHostHints(
  rawHost: string | null | undefined,
  options?: { fetch?: IndexNowHostProbeFetch, timeoutMs?: number },
): Promise<IndexNowHostHint | null> {
  const host = rawHost ? normalizeHost(rawHost) : null
  if (!host)
    return null

  const targetUrl = `https://${host}/`
  if (!isPublicTarget(targetUrl))
    return null

  const fetchFn: IndexNowHostProbeFetch = options?.fetch ?? ((url, init) => publicFetch(url, init))
  const signal = AbortSignal.timeout(options?.timeoutMs ?? PROBE_TIMEOUT_MS)

  try {
    let currentUrl = targetUrl
    let res: Response | null = null
    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
      const candidate = await fetchFn(currentUrl, { method: 'GET', redirect: 'manual', signal })
      if (!REDIRECT_STATUSES.has(candidate.status)) {
        res = candidate
        break
      }
      await candidate.body?.cancel().catch(() => {
        // Redirect body is unused.
      })
      const location = candidate.headers.get('location')
      if (!location || hop === MAX_REDIRECT_HOPS)
        return null
      const resolved = URL.parse(location, currentUrl)
      if (!resolved || !isPublicTarget(resolved.href))
        return null
      currentUrl = resolved.href
    }
    if (!res)
      return null
    if (res.headers.has('x-wix-request-id')
      || res.headers.has('x-wix-renderer-server')
      || /pepyaka/i.test(res.headers.get('server') ?? '')) {
      await res.body?.cancel().catch(() => {
        // Header detection finished without needing the body.
      })
      return { _tag: 'unsupported', platform: 'wix' }
    }
    if (res.headers.has('x-shopid') || res.headers.has('x-shopify-stage')) {
      await res.body?.cancel().catch(() => {
        // Header detection finished without needing the body.
      })
      return { _tag: 'unsupported', platform: 'shopify' }
    }

    const html = await readHeadSample(res)
    if (WIX_META_RE.test(html) || WIX_META_REV_RE.test(html))
      return { _tag: 'unsupported', platform: 'wix' }
    if (BLOGGER_META_RE.test(html))
      return { _tag: 'unsupported', platform: 'blogger' }
    if (CANVA_META_RE.test(html) && CANVA_STATIC_RE.test(html))
      return { _tag: 'unsupported', platform: 'canva' }
    if (SQUARESPACE_CONTEXT_RE.test(html) || SQUARESPACE_META_RE.test(html))
      return { _tag: 'unsupported', platform: 'squarespace' }

    for (const signature of WORDPRESS_PLUGIN_SIGNATURES) {
      if (signature.pattern.test(html)) {
        return {
          _tag: 'wordpress',
          plugin: signature.plugin,
          existingKeyLocation: null,
        }
      }
    }
    if (WORDPRESS_META_RE.test(html) || WORDPRESS_ASSET_RE.test(html))
      return { _tag: 'wordpress', plugin: null, existingKeyLocation: null }

    return null
  }
  catch (error: unknown) {
    // Slow, offline, private-DNS, or blocking hosts degrade cleanly to no advisory hint.
    if (isIgnorableProbeError(error))
      return null
    throw error
  }
}

/**
 * Host hint for IndexNow setup: the homepage probe first, then the Site's
 * sitemap URLs when the homepage gives no answer (for example a host that
 * refuses non-browser requests). The hint is advisory, so a failed sitemap
 * read means no hint, never an error.
 */
export async function resolveIndexNowHostHint(input: {
  probe: () => Promise<IndexNowHostHint | null>
  readSitemapPaths: (() => Promise<readonly string[]>) | null
}): Promise<IndexNowHostHint | null> {
  const probed = await input.probe()
  if (probed || !input.readSitemapPaths)
    return probed
  const paths = await input.readSitemapPaths().catch((error: unknown) => {
    // Advisory only: log the failed read and open setup with no preselected platform.
    logWarn('indexnow.host_hint_sitemap_read_failed', error)
    return null
  })
  return paths && detectWordPressSitemaps(paths)
    ? { _tag: 'wordpress', plugin: null, existingKeyLocation: null }
    : null
}
