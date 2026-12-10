// COPY.md, Status and report assets: the failed collection alert. gscdump
// writes a reason into `lastError`, sometimes a sentence and sometimes an
// engine code such as `registered-host-onboarding-failed`. A code means
// nothing to the reader, so only a sentence is shown.

export const SYNC_FAILURE_COPY = {
  firstSyncTitle: 'The first sync could not finish',
  firstSyncHelp: 'Refresh status to check for changes. If the sync still fails, reconnect Google.',
  collectionTitle: 'Search Console collection failed',
  collectionHelp: 'Search Console data collection failed. Refresh status to check for changes.',
  reconnect: 'Reconnect Google',
} as const

export interface SyncFailureView {
  /** `FirstSync`: no day synced yet, so the Site has no data at all. */
  _tag: 'FirstSync' | 'Collection'
  title: string
  description: string
  /** The engine's own sentence, or null for an engine code. */
  detail: string | null
}

const ENGINE_CODE = /^[a-z0-9]+(?:[-_.][a-z0-9]+)*$/

export function describeSyncFailure(input: { daysSynced: number, lastError: string | null }): SyncFailureView {
  const message = input.lastError?.trim() ?? ''
  const detail = message && !ENGINE_CODE.test(message) ? message : null
  return input.daysSynced > 0
    ? { _tag: 'Collection', title: SYNC_FAILURE_COPY.collectionTitle, description: SYNC_FAILURE_COPY.collectionHelp, detail }
    : { _tag: 'FirstSync', title: SYNC_FAILURE_COPY.firstSyncTitle, description: SYNC_FAILURE_COPY.firstSyncHelp, detail }
}
