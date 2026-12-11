import type { SiteFleetRow } from '~~/layers/core/app/types'
import { SITE_NOT_LINKED_LABEL } from '#layers/pro-gsc/shared/entitlement-copy'

export type SiteSyncStatus = SiteFleetRow['syncStatus']

/** The one wording of a Site's Search Console sync status. */
export const SITE_SYNC_LABELS: Record<SiteSyncStatus, string> = {
  idle: 'Waiting to sync',
  pending: 'Waiting to sync',
  syncing: 'Syncing',
  partial: 'Partially synced',
  synced: 'Synced',
  error: 'Sync failed',
  refused: SITE_NOT_LINKED_LABEL,
}

/** A first sync is queued or running, so the Site has no data to show yet. */
export function isSiteSyncing(status: SiteSyncStatus): boolean {
  return status === 'pending' || status === 'syncing'
}

/**
 * The Site's status can still change without its owner, so a page that shows
 * it should read it again. The SDK reads a held Site as `pending`, but only a
 * `size_pending` hold ends on its own, when the size measurement finishes.
 */
export function awaitsSiteSync(site: Pick<SiteFleetRow, 'syncStatus' | 'hold'>): boolean {
  if (site.hold && site.hold !== 'size_pending')
    return false
  return isSiteSyncing(site.syncStatus)
}
