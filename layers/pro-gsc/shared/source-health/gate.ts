import type { SiteHoldReason } from '@gscdump/contracts'
import type {
  ProShellSourceGateAction,
  ProShellSourceGateKind,
  ProShellSourceGateNotice,
  ProShellSourceGateState,
} from '@nuxtseo/pro-shell/shared/source-gate'
import type { ProjectedSourceHealth, SiteSourceHealthReport } from './projector'
import type { SiteMoveState } from './site-move'
import type { RequestIndexingSourceId, SourceNotice, SourceView } from './state'
import { gscConsoleUrl } from '@gscdump/sdk/gsc-console-url'
import { HELD_LABEL, HELD_TITLE, holdMessage, SITE_LINK_REFUSED } from '../entitlement-copy'
import { gscReconnectHref, SITE_ACCESS_COPY, SITE_ACCESS_LOSS_COPY } from '../site-access'
import { siteCanonicalHostSettingsPath } from './site-move'
import { asOf, leadNotice } from './state'

const SEARCH_CONSOLE_HOME = 'https://search.google.com/search-console'

export const SOURCE_LABELS: Readonly<Record<RequestIndexingSourceId, string>> = {
  'search-console': 'Search Console',
  'indexing': 'URL Inspection',
  'sitemaps': 'Sitemaps',
  'bing': 'Bing',
  'indexnow': 'IndexNow',
  'google-indexing-api': 'Google Indexing API',
}

const SOURCE_ICONS: Readonly<Record<RequestIndexingSourceId, ProShellSourceGateNotice['icon']>> = {
  'search-console': 'search',
  'indexing': 'file-search',
  'sitemaps': 'map',
  'bing': 'bing',
  'indexnow': 'send',
  'google-indexing-api': 'key',
}

export interface SourceGateProjectContext {
  readonly siteId: string
  readonly returnTo: string
  readonly gscProperty?: string | null
  readonly pending?: boolean
  readonly formatDay?: (at: number) => string
}

function defaultFormatDay(at: number): string {
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(at))
}

function consoleUrlFor(gscProperty?: string | null): string {
  return gscProperty
    ? gscConsoleUrl({ siteLabel: gscProperty, resource: 'performance' })
    : SEARCH_CONSOLE_HOME
}

function sourceRoute(source: RequestIndexingSourceId, siteId: string): string {
  const id = encodeURIComponent(siteId)
  switch (source) {
    case 'search-console': return `/pro/dashboard/sites/${id}/search-console`
    case 'indexing': return `/pro/dashboard/sites/${id}/indexing`
    case 'sitemaps': return `/pro/dashboard/sites/${id}/indexing/sitemaps`
    case 'bing': return `/pro/dashboard/sites/${id}/webmaster-tools`
    case 'indexnow': return `/pro/dashboard/sites/${id}/indexing/indexnow`
    case 'google-indexing-api': return `/pro/dashboard/sites/${id}/indexing/submit`
  }
}

function siteMoveNotice(siteMove: SiteMoveState, siteId: string): ProShellSourceGateNotice | null {
  if (siteMove._tag === 'canonical_redirect') {
    return {
      status: 'warning',
      icon: 'caution',
      title: `${siteMove.from} redirects to ${siteMove.to}`,
      line: `Search Console data, sitemaps, and IndexNow follow ${siteMove.from}. Switch the canonical host in Site settings.`,
      action: { _tag: 'Link', label: `Switch to ${siteMove.to}`, to: siteCanonicalHostSettingsPath(siteId) },
      note: null,
    }
  }
  if (siteMove._tag === 'domain_moved') {
    return {
      status: 'warning',
      icon: 'caution',
      title: `${siteMove.from} permanently redirects to ${siteMove.to}`,
      line: `This address redirects permanently to ${siteMove.to}. Connect ${siteMove.to} as a Site to track indexing at the new address.`,
      action: { _tag: 'Link', label: `Connect ${siteMove.to}`, to: '/pro/dashboard/sites/connect' },
      note: null,
    }
  }
  if (siteMove._tag === 'cross_host_sitemaps') {
    return {
      status: 'warning',
      icon: 'caution',
      title: `Sitemaps point to ${siteMove.to}`,
      line: `Active sitemaps belong to ${siteMove.to} instead of ${siteMove.from}. Review your canonical host in Site settings.`,
      action: { _tag: 'Link', label: 'Open Site settings', to: siteCanonicalHostSettingsPath(siteId) },
      note: null,
    }
  }
  if (siteMove._tag === 'host_switch_active') {
    return {
      status: 'neutral',
      icon: 'refresh',
      title: `Switching canonical host to ${siteMove.to}`,
      line: `Preparing Search Console data for ${siteMove.to}. Current reports stay active until cutover finishes.`,
      action: { _tag: 'Link', label: 'View Site settings', to: siteCanonicalHostSettingsPath(siteId) },
      note: null,
    }
  }
  return null
}

function holdNoticeText(by: string): { title: string, line: string } {
  if (by === 'size_limit' || by === 'sitemap_limit' || by === 'size_unknown' || by === 'size_pending') {
    return { title: HELD_TITLE, line: holdMessage(by as SiteHoldReason) }
  }
  return { title: HELD_TITLE, line: 'Collection is held for this Site.' }
}

function accessFaultCopy(
  cause: string,
  source: RequestIndexingSourceId,
  context: SourceGateProjectContext,
  siteMove: SiteMoveState,
): { title: string, line: string, action: ProShellSourceGateAction | null, label: string } {
  if (cause === 'site_moved' || cause === 'host_mismatch') {
    const move = siteMoveNotice(siteMove, context.siteId)
    if (move) {
      return {
        title: move.title ?? 'Site address moved',
        line: move.line,
        action: move.action,
        label: 'Site moved',
      }
    }
    return {
      title: 'Site host mismatch',
      line: 'This Site redirects to another host. Open Site settings to switch the canonical host.',
      action: { _tag: 'Link', label: 'Open Site settings', to: siteCanonicalHostSettingsPath(context.siteId) },
      label: 'Site moved',
    }
  }

  if (cause === 'property_unverified') {
    return {
      title: SITE_ACCESS_LOSS_COPY.property_unverified.title,
      line: SITE_ACCESS_LOSS_COPY.property_unverified.description,
      // Per COPY.md: no Reconnect Google for unverified property.
      action: { _tag: 'Link', label: SITE_ACCESS_COPY.openConsole, to: consoleUrlFor(context.gscProperty), external: true },
      label: 'Not verified',
    }
  }

  if (cause === 'permission_lost') {
    return {
      title: SITE_ACCESS_LOSS_COPY.permission_lost.title,
      line: SITE_ACCESS_LOSS_COPY.permission_lost.description,
      action: { _tag: 'Link', label: SITE_ACCESS_COPY.reconnect, to: gscReconnectHref(context.returnTo), external: true },
      label: 'Access lost',
    }
  }

  if (cause === 'relink_required') {
    if (source === 'bing') {
      return {
        title: 'Bing needs a new link',
        line: 'Your Bing Webmaster Tools link for this Site stopped working. Link this Site again to resume updates.',
        action: { _tag: 'Link', label: 'Open Bing', to: sourceRoute('bing', context.siteId) },
        label: 'Relink',
      }
    }
    return {
      title: 'Search Console needs a new link',
      line: 'The Search Console link for this Site stopped working. Open Manage Sites to review its connection.',
      action: { _tag: 'Link', label: 'Manage Sites', to: '/pro/dashboard/sites' },
      label: 'Relink',
    }
  }

  if (cause === 'reauth_required' || cause === 'scope_missing') {
    if (source === 'google-indexing-api') {
      return {
        title: 'Indexing API access stopped',
        line: 'Google no longer accepts the Indexing API access for this Site. Grant access again to submit URLs.',
        action: { _tag: 'Link', label: 'Submit to Google', to: sourceRoute('google-indexing-api', context.siteId) },
        label: 'Reconnect',
      }
    }
    if (source === 'bing') {
      return {
        title: 'Bing access ended',
        line: 'Reconnect Bing Webmaster Tools to resume crawl and performance updates.',
        action: { _tag: 'Link', label: 'Reconnect Bing', to: '/pro/dashboard/integrations#bing' },
        label: 'Reconnect',
      }
    }
    return {
      title: cause === 'scope_missing' ? 'Google permission missing' : 'Reconnect Google Search Console',
      line: cause === 'scope_missing'
        ? 'Connect again and tick the Search Console box on Google\'s screen so we can check your pages.'
        : 'Google stopped accepting your Search Console connection. Reconnect Google to resume updates.',
      action: { _tag: 'Link', label: SITE_ACCESS_COPY.reconnect, to: gscReconnectHref(context.returnTo), external: true },
      label: 'Reconnect',
    }
  }

  if (cause === 'key_rejected') {
    return {
      title: 'IndexNow key file could not be read',
      line: 'IndexNow could not verify the key file on your Site. Publish the key file again and verify it.',
      action: { _tag: 'Link', label: 'Open IndexNow', to: sourceRoute('indexnow', context.siteId) },
      label: 'Key missing',
    }
  }

  if (cause === 'insufficient_permission') {
    return {
      title: 'Google refused URL Inspection',
      line: 'The connected Google account needs Owner or Full permission on this Search Console property.',
      action: { _tag: 'Link', label: SITE_ACCESS_COPY.openConsole, to: consoleUrlFor(context.gscProperty), external: true },
      label: 'No permission',
    }
  }

  return {
    title: `${SOURCE_LABELS[source]} needs attention`,
    line: 'The connection stopped working. Review your Integration settings to restore updates.',
    action: { _tag: 'Link', label: 'Open Integrations', to: '/pro/dashboard/integrations' },
    label: 'Broken',
  }
}

function unlinkedCopy(
  gap: string,
  source: RequestIndexingSourceId,
  context: SourceGateProjectContext,
): { title: string, line: string, action: ProShellSourceGateAction | null, label: string } {
  if (gap === 'link_refused') {
    return {
      title: 'Site not linked',
      line: SITE_LINK_REFUSED,
      action: { _tag: 'Link', label: 'Manage Sites', to: '/pro/dashboard/sites' },
      label: 'Not linked',
    }
  }

  if (gap === 'awaiting_link') {
    return {
      title: 'Site not linked yet',
      line: 'Search Console is connected to your account, while this Site is not linked yet. Open Manage Sites to check its link status or Free allowance.',
      action: { _tag: 'Link', label: 'Manage Sites', to: '/pro/dashboard/sites' },
      label: 'Waiting to link',
    }
  }

  if (gap === 'account_not_connected') {
    if (source === 'bing') {
      return {
        title: 'Connect Bing Webmaster Tools',
        line: 'Connect Bing once, then link this Site to read Bing crawl and search evidence.',
        action: { _tag: 'Link', label: 'Connect Bing', to: '/pro/dashboard/integrations#bing' },
        label: 'Not connected',
      }
    }
    return {
      title: 'Connect Google Search Console',
      line: 'Connect Google Search Console to read indexing status, sitemaps, and search data for this Site.',
      action: { _tag: 'Link', label: 'Connect Google', to: `/auth/integrations/gsc/connect?scope=read&returnTo=${encodeURIComponent(context.returnTo)}`, external: true },
      label: 'Not connected',
    }
  }

  if (gap === 'no_key' || gap === 'key_not_verified') {
    return {
      title: gap === 'no_key' ? 'Set up IndexNow' : 'Verify your IndexNow key',
      line: gap === 'no_key'
        ? 'Publish an IndexNow key file and verify it to send new and changed pages to Bing and other participating search engines.'
        : 'Publish your key file at the key location and verify it before sending URLs.',
      action: { _tag: 'Link', label: 'Open IndexNow', to: sourceRoute('indexnow', context.siteId) },
      label: gap === 'no_key' ? 'Set up' : 'Verify key',
    }
  }

  if (gap === 'grant_missing') {
    return {
      title: 'Grant Google Indexing API access',
      line: 'Grant Indexing API access to submit job posting or livestream URLs to Google.',
      action: { _tag: 'Link', label: 'Submit to Google', to: sourceRoute('google-indexing-api', context.siteId) },
      label: 'Set up',
    }
  }

  if (gap === 'inspection_off') {
    return {
      title: 'URL Inspection is off',
      line: 'URL Inspection is off for this Site. Request Indexing cannot inspect its URLs right now.',
      action: null,
      label: 'Off',
    }
  }

  if (gap === 'not_linked' || gap === 'not_verified') {
    return {
      title: source === 'bing' ? 'Link this Site to Bing' : 'Link Search Console property',
      line: source === 'bing'
        ? 'Link this Site with your Bing Webmaster Tools account to read Bing crawl evidence.'
        : 'Link a verified Search Console property for this Site.',
      action: { _tag: 'Link', label: source === 'bing' ? 'Open Bing' : 'Manage Sites', to: source === 'bing' ? sourceRoute('bing', context.siteId) : '/pro/dashboard/sites' },
      label: 'Not linked',
    }
  }

  return {
    title: `${SOURCE_LABELS[source]} is not set up`,
    line: `Set up ${SOURCE_LABELS[source]} to collect data for this Site.`,
    action: { _tag: 'Link', label: `Open ${SOURCE_LABELS[source]}`, to: sourceRoute(source, context.siteId) },
    label: 'Not set up',
  }
}

function noticeOf(
  notice: SourceNotice,
  source: RequestIndexingSourceId,
  view: Extract<SourceView, { _tag: 'ready' | 'no_data' }>,
  siteMove: SiteMoveState,
  context: SourceGateProjectContext,
): ProShellSourceGateNotice | null {
  const formatDay = context.formatDay ?? defaultFormatDay
  const timestamp = asOf(view)
  const day = timestamp !== null ? formatDay(timestamp) : null

  if (notice === 'site_moved')
    return siteMoveNotice(siteMove, context.siteId)

  if (notice === 'broken' && view._tag === 'ready' && view.access._tag === 'broken') {
    const copy = accessFaultCopy(view.access.fault, source, context, siteMove)
    return {
      status: 'error',
      icon: 'unlink',
      title: copy.title,
      line: day ? `${copy.line} Saved data stops at ${day}.` : copy.line,
      action: copy.action,
      note: null,
    }
  }

  if (notice === 'disconnected') {
    return {
      status: 'neutral',
      icon: 'unlink',
      title: `${SOURCE_LABELS[source]} is not linked`,
      line: day ? `Saved data stops at ${day}.` : 'Saved data no longer updates.',
      action: { _tag: 'Link', label: 'Manage Sites', to: '/pro/dashboard/sites' },
      note: null,
    }
  }

  if (notice === 'paused') {
    const by = view.work._tag === 'paused' ? view.work.by : 'size_limit'
    const hold = holdNoticeText(by)
    return {
      status: 'neutral',
      icon: 'pause',
      title: hold.title,
      line: hold.line,
      action: { _tag: 'Link', label: 'Manage Sites', to: '/pro/dashboard/sites' },
      note: null,
    }
  }

  if (notice === 'refresh_failed') {
    const overdue = view.work._tag === 'moving'
    return {
      status: 'warning',
      icon: 'caution',
      title: overdue ? `${SOURCE_LABELS[source]} update is delayed` : `${SOURCE_LABELS[source]} refresh failed`,
      line: day
        ? `Showing saved evidence from ${day}. Refresh status to check for changes.`
        : 'Showing the last available evidence. Refresh status to check for changes.',
      action: { _tag: 'Run', label: 'Refresh status', pending: Boolean(context.pending) },
      note: null,
    }
  }

  if (notice === 'stale') {
    return {
      status: 'neutral',
      icon: 'clock',
      title: `${SOURCE_LABELS[source]} data may be stale`,
      line: day
        ? `Last updated ${day}. Refresh status to check for newer data.`
        : `${SOURCE_LABELS[source]} has not updated recently.`,
      action: { _tag: 'Run', label: 'Refresh status', pending: Boolean(context.pending) },
      note: null,
    }
  }

  if (notice === 'partial') {
    return {
      status: 'neutral',
      icon: 'info',
      title: `${SOURCE_LABELS[source]} sync is partial`,
      line: day
        ? `Saved evidence is available up to ${day} while earlier data finishes syncing.`
        : 'Saved evidence is partial while collection finishes.',
      action: null,
      note: null,
    }
  }

  if (notice === 'quiet') {
    if (source === 'bing') {
      return {
        status: 'neutral',
        icon: 'info',
        title: 'No recent Bing activity',
        line: 'Bing reports no impressions for this Site in the last 28 days.',
        action: { _tag: 'Link', label: 'Open Bing', to: sourceRoute('bing', context.siteId) },
        note: null,
      }
    }
    return {
      status: 'neutral',
      icon: 'info',
      title: 'No recent search activity',
      line: 'Google reports no impressions for this Site in the last 28 days.',
      action: { _tag: 'Link', label: 'Open Indexing', to: sourceRoute('indexing', context.siteId) },
      note: null,
    }
  }

  return null
}

/**
 * Project one Source's view into a `ProShellSourceGateState` that
 * `ProShellSourceGate` renders directly at `page`, `card`, or `inline` size.
 */
export function projectSourceGate(
  source: RequestIndexingSourceId,
  report: SiteSourceHealthReport,
  context: SourceGateProjectContext,
): ProShellSourceGateState {
  const entry = report.sources[source]
  const { view } = entry
  const { siteMove } = report

  if (view._tag === 'ready') {
    const lead = leadNotice(view)
    if (lead) {
      return { _tag: 'Open', notice: noticeOf(lead, source, view, siteMove, context) }
    }
    if (siteMove._tag === 'host_switch_active' && (source === 'search-console' || source === 'indexing' || source === 'sitemaps')) {
      return { _tag: 'Open', notice: siteMoveNotice(siteMove, context.siteId) }
    }
    return { _tag: 'Open', notice: null }
  }

  if (view._tag === 'no_data') {
    const lead = leadNotice(view)
    if (lead) {
      return { _tag: 'Open', notice: noticeOf(lead, source, view, siteMove, context) }
    }
    const emptyLine = source === 'indexing'
      ? 'Search Console lists no sitemap URLs to inspect for this Site.'
      : source === 'sitemaps'
        ? 'Search Console lists no sitemap for this Site.'
        : source === 'indexnow'
          ? 'Your IndexNow key is verified, and no URL has been sent yet.'
          : `${SOURCE_LABELS[source]} answered with no data for this Site yet.`
    return {
      _tag: 'Open',
      notice: {
        status: 'neutral',
        icon: 'info',
        title: `No ${SOURCE_LABELS[source]} data yet`,
        line: emptyLine,
        action: null,
        note: null,
      },
    }
  }

  if (view._tag === 'not_applicable') {
    return {
      _tag: 'Closed',
      screen: {
        kind: 'none',
        icon: 'hide',
        title: `${SOURCE_LABELS[source]} is not enabled`,
        line: `${SOURCE_LABELS[source]} does not apply to this Site.`,
        source: null,
        label: 'Not enabled',
        action: null,
        note: null,
        handoff: null,
      },
    }
  }

  if (view._tag === 'unconnected') {
    const copy = unlinkedCopy(view.gap, source, context)
    return {
      _tag: 'Closed',
      screen: {
        kind: 'setup',
        icon: SOURCE_ICONS[source],
        title: copy.title,
        line: copy.line,
        source: null,
        label: copy.label,
        action: copy.action,
        note: null,
        handoff: null,
      },
    }
  }

  if (view._tag === 'paused') {
    const hold = holdNoticeText(view.by)
    return {
      _tag: 'Closed',
      screen: {
        kind: 'neutral',
        icon: 'pause',
        title: hold.title,
        line: hold.line,
        source: null,
        label: HELD_LABEL,
        action: { _tag: 'Link', label: 'Manage Sites', to: '/pro/dashboard/sites' },
        note: null,
        handoff: null,
      },
    }
  }

  if (view._tag === 'pending') {
    const isHostSwitch = siteMove._tag === 'host_switch_active' && view.step === 'preparing'
    return {
      _tag: 'Closed',
      screen: {
        kind: 'waiting',
        icon: SOURCE_ICONS[source],
        title: isHostSwitch
          ? `Switching canonical host to ${siteMove.to}`
          : `Collecting ${SOURCE_LABELS[source]} data`,
        line: isHostSwitch
          ? 'Preparing Search Console data for the canonical host.'
          : `Waiting for the first ${SOURCE_LABELS[source]} results to finish syncing.`,
        source: null,
        label: view.step === 'preparing' ? 'Preparing' : 'Syncing',
        action: null,
        note: null,
        handoff: null,
      },
    }
  }

  if (view._tag === 'sync_failed') {
    if (view.region === 'access') {
      const copy = accessFaultCopy(view.cause, source, context, siteMove)
      return {
        _tag: 'Closed',
        screen: {
          kind: 'error',
          icon: 'unlink',
          title: copy.title,
          line: copy.line,
          source: null,
          label: copy.label,
          action: copy.action,
          note: null,
          handoff: null,
        },
      }
    }
    const kind: ProShellSourceGateKind = view.cause === 'overdue' || view.cause === 'not_started' || view.cause === 'quota'
      ? 'neutral'
      : 'error'
    const title = view.cause === 'quota'
      ? `${SOURCE_LABELS[source]} limit reached`
      : view.cause === 'overdue'
        ? `${SOURCE_LABELS[source]} sync is delayed`
        : `${SOURCE_LABELS[source]} collection failed`
    const line = view.cause === 'quota'
      ? 'The limit was reached. Collection resumes after it resets.'
      : view.cause === 'overdue'
        ? 'The latest sync has not finished yet. Refresh status to check for progress.'
        : 'Collection failed. Refresh status to check for changes.'
    return {
      _tag: 'Closed',
      screen: {
        kind,
        icon: kind === 'error' ? 'caution' : 'clock',
        title,
        line,
        source: null,
        label: view.cause === 'quota' ? 'Limit reached' : view.cause === 'overdue' ? 'Delayed' : 'Failed',
        action: { _tag: 'Run', label: 'Refresh status', pending: Boolean(context.pending) },
        note: null,
        handoff: null,
      },
    }
  }

  // `unknown`
  const title = view.why === 'newer_server'
    ? `${SOURCE_LABELS[source]} status updated`
    : `${SOURCE_LABELS[source]} status unavailable`
  const line = view.why === 'read_failed'
    ? `Could not read ${SOURCE_LABELS[source]} status right now. Retry to check again.`
    : view.why === 'not_read'
      ? `Checking ${SOURCE_LABELS[source]} status.`
      : 'Reload the page to view the latest source status.'
  return {
    _tag: 'Closed',
    screen: {
      kind: view.why === 'not_read' ? 'waiting' : 'error',
      icon: view.why === 'not_read' ? SOURCE_ICONS[source] : 'caution',
      title,
      line,
      source: null,
      label: view.why === 'not_read' ? 'Checking' : 'Unavailable',
      action: view.why === 'read_failed'
        ? { _tag: 'Run', label: 'Retry status check', pending: Boolean(context.pending) }
        : null,
      note: null,
      handoff: null,
    },
  }
}

export interface SourceHealthSummaryItem {
  readonly id: RequestIndexingSourceId
  readonly label: string
  readonly status: 'healthy' | 'warning' | 'error' | 'waiting' | 'neutral'
  readonly stateLabel: string
  readonly gate: ProShellSourceGateState
  readonly to: string
  readonly needsAttention: boolean
}

function summarizeSource(
  entry: ProjectedSourceHealth,
  report: SiteSourceHealthReport,
  context: SourceGateProjectContext,
): SourceHealthSummaryItem {
  const gate = projectSourceGate(entry.id, report, context)
  const { view } = entry
  let status: SourceHealthSummaryItem['status'] = 'healthy'
  let stateLabel = 'Ready'

  if (gate._tag === 'Closed') {
    stateLabel = gate.screen.label
    status = gate.screen.kind === 'error'
      ? 'error'
      : gate.screen.kind === 'waiting'
        ? 'waiting'
        : gate.screen.kind === 'setup'
          ? 'warning'
          : 'neutral'
  }
  else if (gate.notice) {
    status = gate.notice.status === 'error'
      ? 'error'
      : gate.notice.status === 'warning'
        ? 'warning'
        : 'neutral'
    const lead = leadNotice(view)
    stateLabel = lead === 'site_moved'
      ? 'Site moved'
      : lead === 'broken'
        ? 'Access issue'
        : lead === 'stale'
          ? 'Stale'
          : lead === 'partial'
            ? 'Partial'
            : lead === 'paused'
              ? 'Held'
              : lead === 'refresh_failed'
                ? 'Refresh failed'
                : view._tag === 'no_data'
                  ? 'Empty'
                  : 'Notice'
  }
  else if (view._tag === 'no_data') {
    status = 'neutral'
    stateLabel = 'Empty'
  }

  return {
    id: entry.id,
    label: SOURCE_LABELS[entry.id],
    status,
    stateLabel,
    gate,
    to: sourceRoute(entry.id, context.siteId),
    needsAttention: entry.needsAttention,
  }
}

/** Build the ordered Source Health summary items for a Site's 6 Sources. */
export function projectSiteSourceSummary(
  report: SiteSourceHealthReport,
  context: SourceGateProjectContext,
): readonly SourceHealthSummaryItem[] {
  return report.order
    .filter((id) => {
      const view = report.sources[id].view
      if (view._tag === 'not_applicable')
        return false
      if (view._tag === 'unknown' && view.why === 'not_read')
        return false
      return true
    })
    .map(id => summarizeSource(report.sources[id], report, context))
}
