// Lost Search Console access, read from gscdump's lifecycle, as one prompt.
//
// gscdump reports lost access on a Site's `latestError` with two codes, and
// each has its own fix (gscdump.com `server/utils/partner-lifecycle.ts`):
//
//   permission_lost          Search Console no longer lists the property for
//                            the account. A Google account with access must
//                            connect again, or the owner must add the user.
//   gsc_property_unverified  Search Console lists the property, but the account
//                            is no longer verified for it. A new grant changes
//                            nothing; the user verifies ownership again.
//
// This app matched only `permission_lost`, so an unverified Site fell through
// to "Sync failed" with a retry that cannot succeed, and a Site that lost
// permission showed no way to reconnect. The lifecycle stays the record: these
// functions read what the roster and the Site status already read live, and
// nothing here is mirrored onto a column.

import type { LifecycleErrorCode } from '@gscdump/contracts'
import { gscConsoleUrl } from '@gscdump/sdk/gsc-console-url'

/** Why a Site lost Search Console access. */
export type SiteAccessLoss = 'permission_lost' | 'property_unverified'

const LOSS_BY_CODE: Partial<Record<LifecycleErrorCode, SiteAccessLoss>> = {
  permission_lost: 'permission_lost',
  gsc_property_unverified: 'property_unverified',
}

const SEARCH_CONSOLE_HOME = 'https://search.google.com/search-console'

/** The access loss a lifecycle error reports, or null when the Site still has access. */
export function siteAccessLoss(latestError: { code: string } | null | undefined): SiteAccessLoss | null {
  if (!latestError)
    return null
  return LOSS_BY_CODE[latestError.code as LifecycleErrorCode] ?? null
}

/** The Search Console connect flow, returning the reader to `returnTo`. */
export function gscReconnectHref(returnTo: string): string {
  return `/auth/integrations/gsc/connect?returnTo=${encodeURIComponent(returnTo)}`
}

export const SITE_ACCESS_COPY = {
  reconnect: 'Reconnect Google',
  openConsole: 'Open Search Console',
  checkAgain: 'Check again',
} as const

export const SITE_ACCESS_LOSS_COPY = {
  property_unverified: {
    title: 'Search Console property not verified',
    description: 'Your Google account is no longer a verified owner of this property, so data collection stopped. Verify the property in Search Console, or ask an owner for access.',
  },
  permission_lost: {
    title: 'Search Console access lost',
    description: 'Your Google account no longer has access to this property, so data collection stopped. Restore access in Search Console, or reconnect Google.',
  },
} as const

export interface SiteAccessPrompt {
  loss: SiteAccessLoss
  title: string
  description: string
  /** The connect flow, or null when a new grant cannot restore access. */
  reconnectHref: string | null
  /** The property in Search Console, where the reader restores access. */
  consoleUrl: string
}

export interface SiteAccessPromptInput {
  loss: SiteAccessLoss | null
  /** Where Google returns the reader after a reconnect. */
  returnTo: string
  /** The Search Console property, when the lifecycle names one. */
  gscProperty: string | null | undefined
}

/** The prompt for one Site, or null when the Site still has access. */
export function siteAccessPrompt(input: SiteAccessPromptInput): SiteAccessPrompt | null {
  if (!input.loss)
    return null
  const consoleUrl = input.gscProperty
    ? gscConsoleUrl({ siteLabel: input.gscProperty, resource: 'performance' })
    : SEARCH_CONSOLE_HOME
  const { title, description } = SITE_ACCESS_LOSS_COPY[input.loss]
  return {
    loss: input.loss,
    title,
    description: `${description} Then check again.`,
    reconnectHref: input.loss === 'permission_lost' ? gscReconnectHref(input.returnTo) : null,
    consoleUrl,
  }
}

export interface FleetAccessSite {
  siteId: string
  label: string
  /** The roster's boolean. True for both kinds of loss. */
  permissionLost: boolean
  /** The kind of loss. Absent on an older roster row. */
  accessLoss?: SiteAccessLoss | null
}

export interface FleetAccessPrompt {
  title: string
  description: string
  /** The connect flow, or null when no listed Site can recover with a new grant. */
  reconnectHref: string | null
  sites: Array<{ siteId: string, label: string, loss: SiteAccessLoss, to: string }>
}

/** The dashboard prompt for every Site that lost access, or null when none did. */
export function fleetAccessPrompt(input: { sites: ReadonlyArray<FleetAccessSite>, returnTo: string }): FleetAccessPrompt | null {
  const sites = input.sites.flatMap((site) => {
    const loss = site.accessLoss ?? (site.permissionLost ? 'permission_lost' : null)
    return loss
      ? [{ siteId: site.siteId, label: site.label, loss, to: `/pro/dashboard/sites/${encodeURIComponent(site.siteId)}` }]
      : []
  })
  if (!sites.length)
    return null
  return {
    title: `${sites.length} ${sites.length === 1 ? 'Site' : 'Sites'} lost Search Console access`,
    description: 'Request Indexing cannot collect Search Console data for these Sites. Open a Site to see how to restore access.',
    reconnectHref: sites.some(site => site.loss === 'permission_lost') ? gscReconnectHref(input.returnTo) : null,
    sites,
  }
}
