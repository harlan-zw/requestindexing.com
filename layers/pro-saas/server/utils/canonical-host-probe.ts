import { assertPublicUrl, publicFetch } from '~~/server/utils/public-fetch'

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

/**
 * What the probe saw. `Unknown`: the host refused, failed, or could not be
 * reached, so no redirect was seen and none was ruled out.
 */
export type CanonicalHostProbeResult
  = | { readonly _tag: 'Redirects', readonly redirect: CanonicalHostSuggestion }
    | { readonly _tag: 'NoRedirect' }
    | { readonly _tag: 'Unknown' }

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

export type SiteMoveProbeOutcome
  = | { readonly _tag: 'CanonicalRedirect', readonly from: string, readonly to: string, readonly status: 301 | 308 }
    | { readonly _tag: 'DomainMoved', readonly from: string, readonly to: string, readonly status: 301 | 308 }
    | { readonly _tag: 'NoRedirect' }
    | { readonly _tag: 'Unknown' }

async function resolvePermanentDestination(
  from: string,
  sibling: string,
  isBloggerSource: boolean,
  targetUrl: URL,
  fetchFn: CanonicalHostFetch,
  signal: AbortSignal,
): Promise<string | null> {
  let current = targetUrl
  const visited = new Set<string>([current.href])
  for (let hop = 0; hop < MAX_HOPS; hop++) {
    if (!isPublicTarget(current.href))
      return null
    const res = await fetchHop(current.href, fetchFn, signal)
    await cancelBody(res)
    const isPermanent = PERMANENT_REDIRECTS.has(res.status)
    const location = isPermanent ? res.headers.get('location') : null
    if (!location) {
      if (res.status >= 200 && res.status < 300) {
        const finalHost = current.hostname.toLowerCase()
        if (finalHost === from)
          return null
        if (isBloggerSource && BLOGGER_INTERNAL_HOST_RE.test(finalHost))
          return null
        return finalHost
      }
      return null
    }
    const next = URL.parse(location, current)
    if (!next || (next.protocol !== 'https:' && next.protocol !== 'http:') || next.port || next.username || next.password)
      return null
    const nextHost = next.hostname.toLowerCase()
    if (nextHost === from || nextHost === sibling || visited.has(next.href))
      return null
    if (isBloggerSource && BLOGGER_INTERNAL_HOST_RE.test(nextHost))
      return null
    visited.add(next.href)
    current = next
  }
  return null
}

/**
 * Probe `https://<host>/` for a permanent (`301`/`308`) move:
 * - `CanonicalRedirect`: exact apex <-> `www.` sibling permanent redirect whose
 *   target answers `2xx`.
 * - `DomainMoved`: permanent redirect chain (`301`/`308` only) to another
 *   public domain whose final target answers `2xx` and does not loop back.
 * - `NoRedirect`: `from` serves `2xx` itself.
 * - `Unknown`: temporary redirect (`302`/`307`), redirect loop, 4xx/5xx,
 *   private host, or network/timeout error.
 */
export async function probeSiteMoveRedirect(
  rawHost: string | null | undefined,
  options?: { fetch?: CanonicalHostFetch, timeoutMs?: number },
): Promise<SiteMoveProbeOutcome> {
  const from = rawHost ? normalizeHost(rawHost) : null
  if (!from)
    return { _tag: 'NoRedirect' }

  const sibling = siblingHostOf(from)
  const isBloggerSource = BLOGGER_HOST_RE.test(from)
  const fetchFn: CanonicalHostFetch = options?.fetch ?? ((url, init) => publicFetch(url, init))
  const signal = AbortSignal.timeout(options?.timeoutMs ?? PROBE_TIMEOUT_MS)

  try {
    let current = new URL(`https://${from}/`)
    let firstPermanentStatus: 301 | 308 | null = null
    for (let hop = 0; hop < MAX_HOPS; hop++) {
      if (!isPublicTarget(current.href))
        return { _tag: 'Unknown' }
      const res = await fetchHop(current.href, fetchFn, signal)
      await cancelBody(res)
      const isPermanent = PERMANENT_REDIRECTS.has(res.status)
      const location = isPermanent ? res.headers.get('location') : null
      if (!location) {
        if (res.status >= 200 && res.status < 300) {
          const finalHost = current.hostname.toLowerCase()
          if (finalHost === from)
            return { _tag: 'NoRedirect' }
          if (finalHost === sibling && firstPermanentStatus)
            return { _tag: 'CanonicalRedirect', from, to: sibling, status: firstPermanentStatus }
          return { _tag: 'Unknown' }
        }
        return { _tag: 'Unknown' }
      }

      const next = URL.parse(location, current)
      if (!next || (next.protocol !== 'https:' && next.protocol !== 'http:') || next.port || next.username || next.password)
        return { _tag: 'Unknown' }

      const status = res.status as 301 | 308
      const nextHost = next.hostname.toLowerCase()
      if (nextHost === from) {
        current = next
        continue
      }

      firstPermanentStatus ??= status
      if (nextHost === sibling) {
        current = next
        continue
      }

      if (isBloggerSource && BLOGGER_INTERNAL_HOST_RE.test(nextHost))
        return { _tag: 'Unknown' }

      // Permanent cross-domain redirect: resolve the final 2xx destination over
      // permanent hops only, guarding against redirect loops back to `from`.
      const finalTargetHost = await resolvePermanentDestination(from, sibling, isBloggerSource, next, fetchFn, signal)
      if (!finalTargetHost)
        return { _tag: 'Unknown' }
      return { _tag: 'DomainMoved', from, to: finalTargetHost, status }
    }
    return { _tag: 'Unknown' }
  }
  catch (error: unknown) {
    if (!isIgnorableProbeError(error))
      throw error
    return { _tag: 'Unknown' }
  }
}

/**
 * Probes `https://<host>/` for a permanent (301/308) redirect to its exact
 * apex <-> `www.` sibling host, or for a migrated `*.blogspot.*` host that
 * permanently redirects to a custom domain. Routes through `publicFetch` and
 * validates every hop through `assertPublicUrl` so internal/private hosts and
 * DNS answers are never probed.
 */
export async function probeCanonicalHostRedirect(
  rawHost: string | null | undefined,
  options?: { fetch?: CanonicalHostFetch, timeoutMs?: number },
): Promise<CanonicalHostSuggestion | null> {
  const result = await probeCanonicalHost(rawHost, options)
  return result._tag === 'Redirects' ? result.redirect : null
}

/** {@link probeCanonicalHostRedirect}, keeping "could not see" apart from "no redirect". */
export async function probeCanonicalHost(
  rawHost: string | null | undefined,
  options?: { fetch?: CanonicalHostFetch, timeoutMs?: number },
): Promise<CanonicalHostProbeResult> {
  const from = rawHost ? normalizeHost(rawHost) : null
  if (!from)
    return { _tag: 'NoRedirect' }

  const sibling = siblingHostOf(from)
  const isBloggerSource = BLOGGER_HOST_RE.test(from)
  const fetchFn: CanonicalHostFetch = options?.fetch ?? ((url, init) => publicFetch(url, init))
  const signal = AbortSignal.timeout(options?.timeoutMs ?? PROBE_TIMEOUT_MS)

  let resolved: string | null = null
  let migratedTarget: string | null = null
  let unseen = false
  try {
    let current = new URL(`https://${from}/`)
    let hop = 0
    // The host is seen only when the chain ends on a page it serves. Every
    // other end, such as a redirect the probe does not follow, is unseen.
    for (; hop < MAX_HOPS; hop++) {
      if (!isPublicTarget(current.href)) {
        unseen = true
        break
      }
      const res = await fetchHop(current.href, fetchFn, signal)
      await cancelBody(res)
      const location = PERMANENT_REDIRECTS.has(res.status) ? res.headers.get('location') : null
      if (!location) {
        if (res.status >= 200 && res.status < 300)
          resolved = current.hostname.toLowerCase()
        else
          unseen = true
        break
      }
      const next = URL.parse(location, current)
      if (!next || (next.protocol !== 'https:' && next.protocol !== 'http:') || next.port || next.username || next.password) {
        unseen = true
        break
      }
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
      unseen = true
      break
    }
    // Every hop redirected, so the chain's end was never seen.
    if (hop === MAX_HOPS)
      unseen = true
  }
  catch (error: unknown) {
    // Slow, offline, private-DNS, or blocking hosts degrade to no suggestion.
    if (!isIgnorableProbeError(error))
      throw error
    unseen = true
  }

  if (resolved === sibling)
    return { _tag: 'Redirects', redirect: { _tag: 'host-redirects', from, to: sibling } }
  if (isBloggerSource && resolved && resolved !== from && !BLOGGER_INTERNAL_HOST_RE.test(resolved))
    return { _tag: 'Redirects', redirect: { _tag: 'host-redirects', from, to: resolved } }
  return unseen ? { _tag: 'Unknown' } : { _tag: 'NoRedirect' }
}
