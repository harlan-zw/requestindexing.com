export type SiblingTargetResult
  = | { _tag: 'Ok', fromHost: string, toHost: string }
    | { _tag: 'Err', reason: 'invalid-host' | 'not-apex-www-sibling' | 'same-host' }

function normalizeBareHost(input: string | null | undefined): string | null {
  if (!input)
    return null
  const trimmed = input.trim().toLowerCase()
  if (!trimmed)
    return null
  const withoutSc = trimmed.replace(/^sc-domain:/, '')
  const candidate = withoutSc.includes('://') ? withoutSc : `https://${withoutSc}`
  try {
    const parsed = new URL(candidate)
    if (!parsed.hostname || !parsed.hostname.includes('.'))
      return null
    return parsed.hostname.replace(/\.+$/, '')
  }
  catch {
    return null
  }
}

/**
 * Validate that `requestedTarget` is the exact apex <-> `www.` sibling of
 * `currentHost`. Coordinated host switches never move a Site across unrelated
 * domains or arbitrary subdomains.
 */
export function normalizeApexWwwSiblingTarget(
  currentHost: string | null | undefined,
  requestedTarget: string | null | undefined,
): SiblingTargetResult {
  const fromHost = normalizeBareHost(currentHost)
  const toHost = normalizeBareHost(requestedTarget)
  if (!fromHost || !toHost)
    return { _tag: 'Err', reason: 'invalid-host' }
  if (fromHost === toHost)
    return { _tag: 'Err', reason: 'same-host' }
  const isSibling = toHost === `www.${fromHost}` || fromHost === `www.${toHost}`
  if (!isSibling)
    return { _tag: 'Err', reason: 'not-apex-www-sibling' }
  return { _tag: 'Ok', fromHost, toHost }
}

/**
 * Conservative 28-day report window ending 3 days before `now` (UTC) so the
 * window stays inside Google Search Console's freshest available day.
 */
export function defaultHostSwitchReportWindow(now = new Date()): { startDate: string, endDate: string } {
  const endMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - 3 * 86_400_000
  const startMs = endMs - 27 * 86_400_000
  return {
    startDate: new Date(startMs).toISOString().slice(0, 10),
    endDate: new Date(endMs).toISOString().slice(0, 10),
  }
}
