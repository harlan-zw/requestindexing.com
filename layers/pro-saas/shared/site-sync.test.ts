import { describe, expect, it } from 'vitest'
import { awaitsSiteSync } from './site-sync'

describe('awaitsSiteSync', () => {
  it.each([
    { syncStatus: 'pending', hold: null, awaits: true },
    { syncStatus: 'syncing', hold: null, awaits: true },
    { syncStatus: 'synced', hold: null, awaits: false },
    // The SDK reads a held Site as `pending`. Only a size measurement ends on its own.
    { syncStatus: 'pending', hold: 'size_pending', awaits: true },
    { syncStatus: 'pending', hold: 'size_limit', awaits: false },
    { syncStatus: 'pending', hold: 'sitemap_limit', awaits: false },
    { syncStatus: 'pending', hold: 'size_unknown', awaits: false },
  ] as const)('is $awaits for $syncStatus with hold $hold', ({ syncStatus, hold, awaits }) => {
    expect(awaitsSiteSync({ syncStatus, hold })).toBe(awaits)
  })
})
