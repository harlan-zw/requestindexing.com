import type { SiteFleetRow } from '~~/layers/core/app/types/data'
import type { FleetBingSiteInput } from '../../shared/fleet-bing'
import type { FleetGscSiteInput } from '../../shared/fleet-search-console'
import type { FleetDimensionSiteInput } from '../../shared/fleet-search-console-dimensions'
import { overviewSiteLabel } from '../components/overview/overview-sites'

function cleanHostname(site: SiteFleetRow): string {
  if (site.domain)
    return site.domain.replace(/^www\./, '')
  const prop = site.property.trim()
  if (prop.startsWith('sc-domain:'))
    return prop.slice('sc-domain:'.length).replace(/^www\./, '')
  try {
    return new URL(prop.startsWith('http') ? prop : `https://${prop}`).hostname.replace(/^www\./, '')
  }
  catch {
    return overviewSiteLabel(site)
  }
}

export function toFleetGscSites(sites: readonly SiteFleetRow[]): FleetGscSiteInput[] {
  return sites.map((site) => {
    const hostname = cleanHostname(site)
    return {
      id: site.siteId,
      gscdumpSiteId: site.gscdumpSiteId,
      label: overviewSiteLabel(site),
      hostname,
      syncStatus: site.syncStatus,
      newestDateSynced: site.syncedRange?.newest ?? null,
      oldestDateSynced: site.syncedRange?.oldest ?? null,
      lastSyncAt: site.lastSynced ?? null,
      permissionLost: site.permissionLost,
      needsReauth: false,
    }
  })
}

export function toFleetDimensionSites(sites: readonly SiteFleetRow[]): FleetDimensionSiteInput[] {
  return sites.map((site) => {
    const hostname = cleanHostname(site)
    return {
      id: site.siteId,
      gscdumpSiteId: site.gscdumpSiteId,
      label: overviewSiteLabel(site),
      hostname,
    }
  })
}

export function toFleetBingSites(sites: readonly SiteFleetRow[]): FleetBingSiteInput[] {
  return sites.map((site) => {
    const hostname = cleanHostname(site)
    return {
      id: site.siteId,
      gscdumpSiteId: site.gscdumpSiteId,
      label: overviewSiteLabel(site),
      hostname,
    }
  })
}

/** True when a Site has a gscdump engine id and is not held or refused. */
export function isFleetGscReadableSite(site: SiteFleetRow): boolean {
  return Boolean(site.gscdumpSiteId)
    && !site.hold
    && site.syncStatus !== 'refused'
}
