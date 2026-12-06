import type { FactItem } from '@nuxtseo/design-system/app/components/data/UiFactsGrid.vue'
import type { SitemapLiveness } from '#layers/indexing/shared/contracts/sitemap-liveness'
import { isSitemapOnSiteHost } from './sitemap-default'

export interface SitemapDetailSubject {
  path: string
  urlCount: number
  errors: number
  warnings: number
  lastError: string | null
  isPending: boolean
}

export interface SitemapDetailInput {
  selected: SitemapDetailSubject | null
  liveness: SitemapLiveness | null
  livenessPending: boolean
  livenessUnavailable: boolean
  siteHost?: string | null
}

/**
 * Live probes only target the registered Site origin (`probeSitemap` refuses
 * off-origin URLs and falls back to the Site root). Drop the probe result when
 * inspecting an off-host sitemap so we never label an external 404 sitemap as
 * `Reachable · HTTP 200` from the in-host probe.
 */
export function resolveEffectiveSitemapLiveness(
  selected: Pick<SitemapDetailSubject, 'path'> | null,
  liveness: SitemapLiveness | null,
  siteHost?: string | null,
): SitemapLiveness | null {
  if (!selected || !liveness)
    return null
  if (!isSitemapOnSiteHost(selected.path, siteHost))
    return null
  return liveness
}

/**
 * Only show the Search Console issue-evidence disclaimer when Search Console
 * actually reported at least one error or warning count. A fetch failure
 * (`lastError`) with zero reported errors and warnings has no Google count to
 * explain.
 */
export function resolveSitemapIssueEvidence(
  selected: Pick<SitemapDetailSubject, 'errors' | 'warnings'> | null,
): string | null {
  if (!selected || selected.errors + selected.warnings <= 0)
    return null
  return 'Google reports this count. The Search Console feed carries no warning categories or affected URLs for a sitemap.'
}

export function resolveSitemapReachabilityFact(input: SitemapDetailInput): FactItem {
  const { selected, liveness, livenessPending, livenessUnavailable, siteHost } = input
  if (selected && !isSitemapOnSiteHost(selected.path, siteHost))
    return { label: 'Reachability', value: 'Not checked (different host)', status: 'neutral' }
  if (livenessUnavailable)
    return { label: 'Reachability', value: 'Check unavailable', status: 'warning' }
  if (livenessPending)
    return { label: 'Reachability', loading: true }
  const live = resolveEffectiveSitemapLiveness(selected, liveness, siteHost)
  if (!live)
    return { label: 'Reachability', value: 'Checking', status: 'neutral' }
  if (live.status === 'reachable') {
    const code = live.statusCode ?? 200
    if (selected?.lastError) {
      return {
        label: 'Reachability',
        value: `HTTP ${code} now (last fetch failed)`,
        status: 'warning',
      }
    }
    return { label: 'Reachability', value: `Reachable · HTTP ${code}`, status: 'success' }
  }
  if (live.status === 'timeout')
    return { label: 'Reachability', value: 'Timed out', status: 'warning' }
  return {
    label: 'Reachability',
    value: live.statusCode ? `HTTP ${live.statusCode}` : 'Unreachable',
    status: 'error',
  }
}

export function resolveSitemapVerdict(input: {
  selected: SitemapDetailSubject | null
  liveness: SitemapLiveness | null
  siteHost?: string | null
  formattedLastDownloaded: string
}): string {
  const { selected, liveness, siteHost, formattedLastDownloaded } = input
  if (!selected)
    return ''
  const live = resolveEffectiveSitemapLiveness(selected, liveness, siteHost)
  if (live && live.status !== 'reachable') {
    const state = live.statusCode
      ? `returns HTTP ${live.statusCode}`
      : live.status === 'timeout' ? 'is timing out' : 'is unreachable'
    return `${selected.path} ${state}.`
  }
  if (selected.lastError) {
    if (live?.status === 'reachable')
      return `Last sitemap fetch failed (${selected.lastError}). A live check returned HTTP ${live.statusCode ?? 200}; waiting for the next sync to confirm.`
    return `The last sitemap fetch failed: ${selected.lastError}`
  }
  if (selected.errors > 0)
    return `${selected.errors} error${selected.errors === 1 ? '' : 's'} reported for ${selected.path}.`
  if (selected.warnings > 0)
    return `${selected.warnings} warning${selected.warnings === 1 ? '' : 's'} reported for ${selected.path}.`
  if (selected.isPending)
    return `${selected.path} is waiting for Google to process it.`
  if (live?.status === 'reachable')
    return `${selected.path} is reachable. Last recorded fetch: ${selected.urlCount.toLocaleString()} URLs on ${formattedLastDownloaded}.`
  return `${selected.path} has no reported sitemap issues.`
}
