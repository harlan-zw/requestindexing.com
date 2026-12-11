import { describe, expect, it } from 'vitest'
import { fleetAccessPrompt, siteAccessLoss, siteAccessPrompt } from './site-access'

// Synthetic lifecycle errors, shaped like gscdump's `latestError`.
const permissionLost = { code: 'permission_lost', message: 'User does not have sufficient permission for site.', retryable: false } as const
const unverified = { code: 'gsc_property_unverified', message: 'User does not have sufficient permission for site.', retryable: false } as const
const syncFailed = { code: 'sync_failed', message: 'Timed out.', retryable: true } as const

describe('siteAccessLoss', () => {
  it('reads permission lost from the lifecycle error', () => {
    expect(siteAccessLoss(permissionLost)).toBe('permission_lost')
  })

  // gscdump splits an unverified property out of `permission_lost`. A reader
  // that matched only `permission_lost` showed these Sites a retry that
  // cannot succeed.
  it('reads an unverified property as lost access too', () => {
    expect(siteAccessLoss(unverified)).toBe('property_unverified')
  })

  it('reads a healthy or merely failed Site as no loss', () => {
    expect(siteAccessLoss(null)).toBeNull()
    expect(siteAccessLoss(undefined)).toBeNull()
    expect(siteAccessLoss(syncFailed)).toBeNull()
  })
})

describe('siteAccessPrompt', () => {
  it('asks the reader to reconnect Google when permission is lost', () => {
    const prompt = siteAccessPrompt({
      loss: siteAccessLoss(permissionLost),
      returnTo: '/pro/dashboard/sites/site_a/indexing',
      gscProperty: 'sc-domain:alpha.example',
    })
    expect(prompt).toMatchObject({
      loss: 'permission_lost',
      title: 'Search Console access lost',
      reconnectHref: '/auth/integrations/gsc/connect?returnTo=%2Fpro%2Fdashboard%2Fsites%2Fsite_a%2Findexing',
    })
    expect(prompt?.consoleUrl).toContain('search.google.com/search-console')
    expect(prompt?.description).toContain('reconnect Google')
  })

  // A new grant for the same account changes nothing for an unverified
  // property, so the prompt sends the reader to verify ownership instead.
  it('asks the reader to verify ownership when the property is unverified', () => {
    const prompt = siteAccessPrompt({ loss: siteAccessLoss(unverified), returnTo: '/pro/dashboard', gscProperty: null })
    expect(prompt).toMatchObject({
      loss: 'property_unverified',
      title: 'Search Console property not verified',
      reconnectHref: null,
      consoleUrl: 'https://search.google.com/search-console',
    })
  })

  it('shows no prompt for a healthy Site', () => {
    expect(siteAccessPrompt({ loss: siteAccessLoss(null), returnTo: '/pro/dashboard', gscProperty: 'sc-domain:alpha.example' })).toBeNull()
    expect(siteAccessPrompt({ loss: siteAccessLoss(syncFailed), returnTo: '/pro/dashboard', gscProperty: 'sc-domain:alpha.example' })).toBeNull()
  })

  it('writes no em dash in any prompt', () => {
    for (const loss of ['permission_lost', 'property_unverified'] as const) {
      const prompt = siteAccessPrompt({ loss, returnTo: '/pro/dashboard', gscProperty: null })!
      expect(`${prompt.title} ${prompt.description}`).not.toMatch(/—|–/)
    }
  })
})

describe('fleetAccessPrompt', () => {
  const healthy = { siteId: 'site_h', label: 'healthy.example', permissionLost: false, accessLoss: null }
  const lost = { siteId: 'site_a', label: 'alpha.example', permissionLost: true, accessLoss: 'permission_lost' as const }
  const unverifiedSite = { siteId: 'site_b', label: 'beta.example', permissionLost: true, accessLoss: 'property_unverified' as const }

  it('lists every Site that lost access, with a reconnect action', () => {
    const prompt = fleetAccessPrompt({ sites: [healthy, lost, unverifiedSite], returnTo: '/pro/dashboard' })
    expect(prompt).toMatchObject({
      title: '2 Sites lost Search Console access',
      reconnectHref: '/auth/integrations/gsc/connect?returnTo=%2Fpro%2Fdashboard',
      sites: [
        { siteId: 'site_a', label: 'alpha.example', loss: 'permission_lost', to: '/pro/dashboard/sites/site_a' },
        { siteId: 'site_b', label: 'beta.example', loss: 'property_unverified', to: '/pro/dashboard/sites/site_b' },
      ],
    })
  })

  it('names one Site in the singular', () => {
    expect(fleetAccessPrompt({ sites: [lost], returnTo: '/pro/dashboard' })?.title).toBe('1 Site lost Search Console access')
  })

  it('offers no reconnect when every Site only needs verification', () => {
    expect(fleetAccessPrompt({ sites: [unverifiedSite], returnTo: '/pro/dashboard' })?.reconnectHref).toBeNull()
  })

  // An older roster row carries only the boolean. It still reads as lost.
  it('reads a roster row without a loss reason as permission lost', () => {
    const prompt = fleetAccessPrompt({ sites: [{ siteId: 'site_c', label: 'gamma.example', permissionLost: true }], returnTo: '/pro/dashboard' })
    expect(prompt?.sites[0]?.loss).toBe('permission_lost')
  })

  it('shows no prompt when every Site is healthy', () => {
    expect(fleetAccessPrompt({ sites: [healthy], returnTo: '/pro/dashboard' })).toBeNull()
    expect(fleetAccessPrompt({ sites: [], returnTo: '/pro/dashboard' })).toBeNull()
  })
})
