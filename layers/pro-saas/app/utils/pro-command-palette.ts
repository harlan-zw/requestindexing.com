// Request Indexing's half of `ProShellCommandPalette`: the fleet pages it
// offers, and the Site pages the shell's Sites group lists per Site.
//
// The Site pages come from the Site nav manifest rather than a hand-kept
// list, so the palette cannot offer a surface the sidebar does not have, and a
// flagged row (Bing) stays hidden in both while its flag is off.
import type { ProShellCommand, ProShellCommandGroup } from '@nuxtseo/pro-shell/shared/commands'
import type { ProShellSitePage } from '@nuxtseo/pro-shell/shared/sites'
import type { ProNavSite } from '#layers/pro-features/app/composables/useProSingleSiteNav'
import type { ProFeatureFlags } from '#layers/pro-features/shared/manifest'
import { expandProSiteRoute, proSiteFeatureChildren, proSiteFeatureManifest, proSiteFeatureNavOrder } from '#layers/pro-features/shared/manifest'
import { proNavGroups } from '#layers/pro-features/shared/nav-groups'
import { proNavSiteRef } from './pro-shell-sites'

/** The pages outside any one Site, filtered by runtime feature flags. */
export function proFleetCommandGroup(flags: ProFeatureFlags = {}): ProShellCommandGroup {
  return {
    id: 'navigation',
    label: 'Navigation',
    commands: [
      { id: 'dashboard', label: 'Dashboard', icon: 'home', to: '/pro/dashboard' },
      { id: 'search-console-performance', label: 'Search Console · Performance', icon: 'google', to: '/pro/dashboard/search-console/overview', keywords: ['gsc', 'clicks', 'impressions', 'queries', 'pages'] },
      { id: 'indexing', label: 'Search Console · Indexing', icon: 'database', to: '/pro/dashboard/indexing', keywords: ['submit', 'coverage', 'indexed'] },
      ...(flags.bing
        ? [
            { id: 'bing-performance', label: 'Bing · Performance', icon: 'bing', to: '/pro/dashboard/webmaster-tools/overview', keywords: ['bing', 'webmaster tools', 'clicks', 'impressions', 'queries', 'pages'] },
            { id: 'bing-indexing', label: 'Bing · Indexing', icon: 'bing', to: '/pro/dashboard/webmaster-tools/indexing', keywords: ['bing', 'crawl', 'index', 'sitemaps', 'webmaster tools'] },
          ]
        : []),
      { id: 'manage-sites', label: 'Manage Sites', icon: 'settings', to: '/pro/dashboard/sites', keywords: ['remove', 'sites'] },
      { id: 'connect-site', label: 'Connect a Site', icon: 'add', to: '/pro/dashboard/sites/connect', keywords: ['search console', 'gsc', 'properties'] },
      { id: 'team-settings', label: 'Team settings', icon: 'settings', to: '/pro/dashboard/team/settings', keywords: ['workspace'] },
      { id: 'members', label: 'Members', icon: 'users', to: '/pro/dashboard/team/members', keywords: ['invite', 'team'] },
      { id: 'notifications', label: 'Notifications', icon: 'bell', to: '/pro/dashboard/settings/notifications', keywords: ['alerts', 'digest', 'summary', 'webhook', 'slack', 'discord'] },
      ...(flags.billing
        ? [{ id: 'billing', label: 'Billing', icon: 'credit-card' as const, to: '/pro/dashboard/settings/billing', keywords: ['subscription', 'invoices', 'upgrade', 'stripe'] }]
        : []),
      { id: 'account', label: 'Account', icon: 'user', to: '/pro/dashboard/account' },
      { id: 'integrations', label: 'Integrations', icon: 'plug', to: '/pro/dashboard/integrations', keywords: ['search console', 'gsc', 'bing', 'reconnect'] },
      { id: 'developers', label: 'Developers', icon: 'terminal', to: '/pro/dashboard/developers', keywords: ['api', 'mcp', 'cli', 'gscdump'] },
    ],
  }
}

/** The pages outside any one Site. The shell draws them after its Sites group. */
export const PRO_FLEET_COMMAND_GROUP: ProShellCommandGroup = proFleetCommandGroup()

const SITE_PLACEHOLDER = ':site'
const groupLabels = new Map(proNavGroups.map(group => [group.id, group.label]))

const SITE_PAGE_KEYWORDS: Partial<Record<string, readonly string[]>> = {
  'search-console': ['gsc', 'performance', 'clicks', 'impressions'],
  'search-console.queries': ['gsc', 'keywords', 'search terms'],
  'search-console.pages': ['gsc', 'urls', 'landing pages'],
  'indexing': ['coverage', 'verdict', 'inspection'],
  'indexing.submissions': ['submit', 'google', 'indexnow', 'receipts'],
  'indexing.submit': ['google', 'indexing api', 'notify'],
  'indexing.indexnow': ['bing', 'automatic sending', 'key'],
  'indexing.sitemaps': ['xml', 'feeds', 'discovery'],
  'indexing.urls': ['inspected', 'verdicts', 'coverage'],
  'indexing.watched': ['checkpoints', 'scheduled'],
}

/**
 * The Site pages for `proShell.sitePages`: the Site overview, then every Site
 * nav row in sidebar order whose flag is on. A group's Overview row is the
 * group itself: "Indexing", not "Indexing: Overview". A deep-link-only page
 * follows the row it belongs to, so "IndexNow" still finds its page.
 */
export function proSitePalettePages(flags: ProFeatureFlags): ProShellSitePage[] {
  const root = expandProSiteRoute('/pro/dashboard/sites/:id()', SITE_PLACEHOLDER)
  const pages: ProShellSitePage[] = [{ id: 'overview', label: 'Overview', path: '' }]
  for (const featureId of proSiteFeatureNavOrder.flatMap(id => [id, ...proSiteFeatureChildren(id)])) {
    const entry = proSiteFeatureManifest[featureId]
    if ('flag' in entry && entry.flag && !flags[entry.flag])
      continue
    const group = entry.group === 'footer' ? null : groupLabels.get(entry.group)
    const label = group ? (entry.label === 'Overview' || entry.label === group ? group : `${group}: ${entry.label}`) : entry.label
    const path = expandProSiteRoute(entry.route, SITE_PLACEHOLDER).slice(root.length).replace(/^\/+/, '')
    pages.push({ id: featureId, label, path, icon: entry.icon })
  }
  return pages
}

/**
 * Direct navigation commands for the Site currently in scope, so pressing Cmd+K
 * jumps straight to Indexing, Submissions, Sitemaps, Search Console, or URLs
 * without typing the Site name first.
 */
export function proCurrentSiteCommandGroup(
  site: ProNavSite | null | undefined,
  flags: ProFeatureFlags = {},
): ProShellCommandGroup | null {
  const ref = site ? proNavSiteRef(site) : ''
  if (!ref)
    return null
  const root = `/pro/dashboard/sites/${encodeURIComponent(ref)}`
  const label = site?.domain || site?.name || 'Current Site'
  const pages = proSitePalettePages(flags)
  const commands: ProShellCommand[] = pages.map(page => ({
    id: `current-site:${page.id}`,
    label: page.label,
    icon: page.icon ?? 'home',
    to: page.path ? `${root}/${page.path}` : root,
    keywords: SITE_PAGE_KEYWORDS[page.id],
  }))
  return {
    id: 'current-site',
    label,
    commands,
  }
}
