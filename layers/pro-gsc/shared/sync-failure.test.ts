import { describe, expect, it } from 'vitest'
import { describeSyncFailure } from './sync-failure'

describe('describeSyncFailure', () => {
  // gscdump marks a 0-day Site whose onboarding stopped with this reason. The
  // reader saw the raw code, or no alert at all.
  it('names a failed first sync in plain words and hides the engine code', () => {
    expect(describeSyncFailure({ daysSynced: 0, lastError: 'registered-host-onboarding-failed' })).toEqual({
      _tag: 'FirstSync',
      title: 'The first sync could not finish',
      description: 'Refresh status to check for changes. If the sync still fails, reconnect Google.',
      detail: null,
    })
  })

  it('keeps a plain-language engine message as detail', () => {
    expect(describeSyncFailure({ daysSynced: 0, lastError: 'Google returned no data for this property.' }).detail)
      .toBe('Google returned no data for this property.')
  })

  it('reads a failure after synced days as a collection failure', () => {
    expect(describeSyncFailure({ daysSynced: 12, lastError: 'sync_failed' })).toEqual({
      _tag: 'Collection',
      title: 'Search Console collection failed',
      description: 'Search Console data collection failed. Refresh status to check for changes.',
      detail: null,
    })
  })
})
