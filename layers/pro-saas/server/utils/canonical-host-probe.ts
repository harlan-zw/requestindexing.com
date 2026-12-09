import { validatePublicSitemapUrl } from '~~/layers/core/server/app/services/sitemap-fetch'

const MAX_HOPS = 3
const PROBE_TIMEOUT_MS = 3_000
const PERMANENT_REDIRECTS = new Set([301, 308])
const HEAD_UNSUPPORTED_STATUSES = new Set([405, 501])
const BLOGGER_HOST_RE = /\.blogspot\.[a-z.]{2,}$/i
const BLOGGER_INTERNAL_HOST_RE = /(?:^|\.)(?:blogspot\.[a-z.]{2,}|blogger\.com|google\.com)$/i

export type CanonicalHostFetch = (url: string, init: { method: 'HEAD' | 'GET', redirect: 'manual', signal: AbortSignal }) => Promise<Response>

export interface CanonicalHostSuggestion {
  readonly _tag: 'host-redirects'
  readonly from: string
  readonly to: string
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

function siblingHostOf(host: string): string {
  return host.startsWith('www.') ? host.slice(4) : `www.${host}`
}

async function cancelBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel()
  }
  catch (error: unknown) {
    if (error instanceof TypeError || error instanceof DOMException)
      return
    throw error
  }
}

async function fetchHop(url: string, fetchFn: CanonicalHostFetch, signal: AbortSignal): Promise<Response> {
  const head = await fetchFn(url, { method: 'HEAD', redirect: 'manual', signal })
  if (!HEAD_UNSUPPORTED_STATUSES.has(head.status))
    return head
  await cancelBody(head)
  return fetchFn(url, { method: 'GET', redirect: 'manual', signal })
}

/**
 * Probes `https://<host>/` for a permanent (301/308) redirect to its exact
 * apex <-> `www.` sibling host, or for a migrated `*.blogspot.*` host that
 * permanently redirects to a custom domain. Validates every hop through
 * `validatePublicSitemapUrl` so internal/private hosts are never probed.
 */
export async function probeCanonicalHostRedirect(
  rawHost: string | null | undefined,
  options?: { fetch?: CanonicalHostFetch, timeoutMs?: number },
): Promise<CanonicalHostSuggestion | null> {
  const from = rawHost ? normalizeHost(rawHost) : null
  if (!from)
    return null

  const sibling = siblingHostOf(from)
  const isBloggerSource = BLOGGER_HOST_RE.test(from)
  const fetchFn: CanonicalHostFetch = options?.fetch ?? ((url, init) => globalThis.fetch(url, init))
  const signal = AbortSignal.timeout(options?.timeoutMs ?? PROBE_TIMEOUT_MS)

  let resolved: string | null = null
  let migratedTarget: string | null = null
  try {
    let current = new URL(`https://${from}/`)
    for (let hop = 0; hop < MAX_HOPS; hop++) {
      if (validatePublicSitemapUrl(current.href)._tag === 'Err')
        break
      const res = await fetchHop(current.href, fetchFn, signal)
      await cancelBody(res)
      const location = PERMANENT_REDIRECTS.has(res.status) ? res.headers.get('location') : null
      if (!location) {
        if (res.status >= 200 && res.status < 300)
          resolved = current.hostname.toLowerCase()
        break
      }
      const next = URL.parse(location, current)
      if (!next || (next.protocol !== 'https:' && next.protocol !== 'http:') || next.port || next.username || next.password)
        break
      const nextHost = next.hostname.toLowerCase()
      if (nextHost === from || nextHost === sibling) {
        current = next
        continue
      }
      if (isBloggerSource && !BLOGGER_INTERNAL_HOST_RE.test(nextHost)) {
        if (!migratedTarget)
          migratedTarget = nextHost
        if (nextHost === migratedTarget || nextHost === siblingHostOf(migratedTarget)) {
          current = next
          continue
        }
      }
      break
    }
  }
  catch (error: unknown) {
    // Slow, offline, or blocking hosts degrade to no suggestion.
    if (!(error instanceof TypeError || error instanceof DOMException))
      throw error
  }

  if (resolved === sibling)
    return { _tag: 'host-redirects', from, to: sibling }
  if (isBloggerSource && resolved && resolved !== from && !BLOGGER_INTERNAL_HOST_RE.test(resolved))
    return { _tag: 'host-redirects', from, to: resolved }
  return null
}
