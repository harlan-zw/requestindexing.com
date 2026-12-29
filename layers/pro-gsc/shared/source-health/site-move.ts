/**
 * Pure classification for Site moved / canonical redirect signals.
 *
 * Joins live redirect probes (`gsc-host-suggestion.get.ts`), active
 * `site_host_switches` cutovers, and cross-host sitemap targets into one
 * discriminated union so every dashboard surface names the same cause and
 * points to the right repair action.
 */

export interface CanonicalRedirectSignal {
  readonly _tag: 'CanonicalRedirect'
  readonly from: string
  readonly to: string
  readonly status?: 301 | 308
}

export interface DomainMovedSignal {
  readonly _tag: 'DomainMoved'
  readonly from: string
  readonly to: string
  readonly status?: 301 | 308
}

export type SiteMoveProbeSignal = CanonicalRedirectSignal | DomainMovedSignal

export interface ActiveHostSwitchSignal {
  readonly fromHost: string
  readonly toHost: string
  readonly state: 'pending_collection' | 'promoting' | 'completed' | 'failed' | 'aborted'
}

export interface CrossHostSitemapSignal {
  readonly siteHost: string
  readonly targetHost: string
}

export type SiteMoveState
  = | { readonly _tag: 'none' }
    | { readonly _tag: 'host_switch_active', readonly from: string, readonly to: string, readonly state: 'pending_collection' | 'promoting' }
    | { readonly _tag: 'canonical_redirect', readonly from: string, readonly to: string, readonly status?: 301 | 308 }
    | { readonly _tag: 'domain_moved', readonly from: string, readonly to: string, readonly status?: 301 | 308 }
    | { readonly _tag: 'cross_host_sitemaps', readonly from: string, readonly to: string }

export interface ClassifySiteMoveInput {
  readonly activeHostSwitch?: ActiveHostSwitchSignal | null
  readonly siteMove?: SiteMoveProbeSignal | null
  readonly hostSuggestion?: { readonly _tag: 'host-redirects', readonly from: string, readonly to: string } | null
  readonly crossHostSitemaps?: CrossHostSitemapSignal | null
}

function isApexWwwSibling(from: string, to: string): boolean {
  const a = from.trim().toLowerCase().replace(/\.+$/, '')
  const b = to.trim().toLowerCase().replace(/\.+$/, '')
  if (!a || !b || a === b)
    return false
  return b === `www.${a}` || a === `www.${b}`
}

/**
 * Classify moved-host state with deterministic precedence:
 * 1. An active `site_host_switches` cutover supersedes redirect warnings so the
 *    owner sees progress instead of a duplicate prompt.
 * 2. A permanent apex <-> `www.` canonical redirect points to Site settings to
 *    switch the canonical host.
 * 3. A permanent redirect to another domain reports `site_moved`.
 * 4. Cross-host sitemaps report a host mismatch when no redirect probe ran.
 */
export function classifySiteMove(input: ClassifySiteMoveInput): SiteMoveState {
  const active = input.activeHostSwitch
  if (active && (active.state === 'pending_collection' || active.state === 'promoting')) {
    return {
      _tag: 'host_switch_active',
      from: active.fromHost,
      to: active.toHost,
      state: active.state,
    }
  }

  if (input.siteMove) {
    if (input.siteMove._tag === 'CanonicalRedirect') {
      return {
        _tag: 'canonical_redirect',
        from: input.siteMove.from,
        to: input.siteMove.to,
        ...(input.siteMove.status && { status: input.siteMove.status }),
      }
    }
    return {
      _tag: 'domain_moved',
      from: input.siteMove.from,
      to: input.siteMove.to,
      ...(input.siteMove.status && { status: input.siteMove.status }),
    }
  }

  if (input.hostSuggestion?._tag === 'host-redirects') {
    const { from, to } = input.hostSuggestion
    return isApexWwwSibling(from, to)
      ? { _tag: 'canonical_redirect', from, to }
      : { _tag: 'domain_moved', from, to }
  }

  if (input.crossHostSitemaps) {
    const { siteHost, targetHost } = input.crossHostSitemaps
    if (isApexWwwSibling(siteHost, targetHost))
      return { _tag: 'canonical_redirect', from: siteHost, to: targetHost }
    return { _tag: 'cross_host_sitemaps', from: siteHost, to: targetHost }
  }

  return { _tag: 'none' }
}

/** True when the Site's registered host permanently redirects elsewhere or mismatches its sitemaps. */
export function isSiteMovedWarning(state: SiteMoveState): state is Extract<SiteMoveState, { _tag: 'canonical_redirect' | 'domain_moved' | 'cross_host_sitemaps' }> {
  return state._tag === 'canonical_redirect' || state._tag === 'domain_moved' || state._tag === 'cross_host_sitemaps'
}

/** Deep link to the canonical host switch control in Site settings. */
export function siteCanonicalHostSettingsPath(siteId: string): string {
  return `/pro/dashboard/sites/${encodeURIComponent(siteId)}/settings#canonical-host`
}
