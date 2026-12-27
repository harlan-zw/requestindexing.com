import { hash } from 'ohash'
import { logWarn } from '~~/shared/logging'

/**
 * Minimal structural cache surface matching Nitro's `useStorage('cache')` so
 * pure unit tests can pass an in-memory Map without Nitro globals.
 */
export interface ToolResultCacheStorage {
  getItem: <T = unknown>(key: string) => Promise<T | null>
  setItem: (key: string, value: unknown, opts?: { ttl: number }) => Promise<void>
}

export const CHECK_INDEX_CACHE_TTL_SECONDS = 1800 // 30 minutes
export const SITE_REPORT_CACHE_TTL_SECONDS = 7200 // 2 hours

export type CheckedToolUrlResult
  = | { _tag: 'Ok', url: string }
    | { _tag: 'Err', message: string }

/**
 * Validate and normalize a URL submitted to the free index checkers before
 * calling upstream providers or touching the shared result cache. Rejects
 * raw interior whitespace, non-http(s) schemes, and embedded credentials, and
 * strips fragments so cached entries never leak sensitive URL parts across callers.
 */
export function normalizeCheckedToolUrl(raw: unknown): CheckedToolUrlResult {
  if (typeof raw !== 'string' || !raw.trim())
    return { _tag: 'Err', message: 'URL is required' }

  const trimmed = raw.trim()
  if (/\s/.test(trimmed))
    return { _tag: 'Err', message: 'Remove spaces from the URL before checking it.' }

  const candidate = /^[a-z][a-z\d+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`
  if (!/^https?:\/\//i.test(candidate) || !URL.canParse(candidate))
    return { _tag: 'Err', message: 'Invalid URL format' }

  const parsed = new URL(candidate)
  if (!parsed.hostname || parsed.username || parsed.password)
    return { _tag: 'Err', message: 'Enter an http or https URL without a username or password.' }

  parsed.hash = ''
  return { _tag: 'Ok', url: parsed.href }
}

/**
 * Normalize and hash a checked URL into a bounded, deterministic cache key.
 * Preserves path case and query params (which can change indexing), while
 * lowercasing protocol/host and trimming a single trailing slash on non-root paths.
 */
export function normalizeToolUrlCacheKey(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  const withScheme = trimmed.startsWith('http://') || trimmed.startsWith('https://')
    ? trimmed
    : `https://${trimmed}`
  try {
    const parsed = new URL(withScheme)
    const host = parsed.hostname.toLowerCase()
    const path = parsed.pathname.length > 1 && parsed.pathname.endsWith('/')
      ? parsed.pathname.slice(0, -1)
      : parsed.pathname
    return `tool-cache:v2:check-index:${hash(`${parsed.protocol}//${host}${path}${parsed.search}`)}`
  }
  catch {
    return `tool-cache:v2:check-index:${hash(withScheme.toLowerCase())}`
  }
}

export function normalizeToolDomainCacheKey(domain: string): string {
  const clean = domain.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  return `tool-cache:v2:site-report:${hash(clean)}`
}

export async function readToolResultCache<T>(storage: ToolResultCacheStorage, key: string): Promise<T | null> {
  return storage.getItem<T>(key).catch((err) => {
    logWarn('kv.best_effort_read_failed', err, { fn: 'toolCache.read', key })
    return null
  })
}

export async function writeToolResultCache(
  storage: ToolResultCacheStorage,
  key: string,
  value: unknown,
  ttl: number,
): Promise<void> {
  await storage.setItem(key, value, { ttl }).catch((err) => {
    logWarn('kv.best_effort_write_failed', err, { fn: 'toolCache.write', key })
  })
}
