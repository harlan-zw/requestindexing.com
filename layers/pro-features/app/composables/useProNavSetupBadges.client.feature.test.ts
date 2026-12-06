import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

vi.mock('#layers/pro-gsc/app/composables/useProGscdump', () => ({
  useProBingIntegration: () => ({ state: ref({ _tag: 'unavailable' }) }),
}))

const session = ref<{
  gscConnected?: boolean
  gscdumpAccountStatus?: 'ready' | 'reauth_required' | 'refresh_missing' | 'disconnected' | null
}>({})

Object.assign(globalThis, {
  useUserSession: () => ({ session }),
  useNuxtData: () => ({ data: ref({ sites: [] }) }),
})

const { decorateSiteNavLink, useProNavSetupBadges } = await import('./useProNavSetupBadges')

describe('useProNavSetupBadges', () => {
  beforeEach(() => {
    session.value = {}
  })

  it.each(['reauth_required', 'refresh_missing'] as const)('shows a Reconnect warning chip on gscSetup when account status is %s', (status) => {
    session.value = { gscConnected: true, gscdumpAccountStatus: status }

    const { gscSetup, integrationsSetup } = useProNavSetupBadges()

    expect(gscSetup.value).toEqual({
      verb: 'Reconnect',
      tooltip: 'Search Console needs reconnecting to resume data collection',
      tone: 'warning',
    })
    expect(integrationsSetup.value).toMatchObject({ verb: 'Reconnect', tone: 'warning' })
  })

  it('shows a Connect chip when Search Console is not connected', () => {
    session.value = { gscConnected: false, gscdumpAccountStatus: null }

    const { gscSetup } = useProNavSetupBadges()

    expect(gscSetup.value).toEqual({
      verb: 'Connect',
      tooltip: 'Connect Google Search Console to load this Site\'s search data',
    })
  })

  it('clears the chip when Search Console is connected and healthy', () => {
    session.value = { gscConnected: true, gscdumpAccountStatus: 'ready' }

    const { gscSetup } = useProNavSetupBadges()

    expect(gscSetup.value).toBeNull()
  })

  it('attaches the Reconnect warning chip to the Search Console nav item', () => {
    session.value = { gscConnected: true, gscdumpAccountStatus: 'reauth_required' }
    const { gscSetup } = useProNavSetupBadges()

    const link = decorateSiteNavLink(
      {
        id: 'search-console',
        label: 'Search Console',
        icon: 'search',
        to: '/pro/dashboard/sites/s_alpha/search-console',
        pending: true,
        pendingTooltip: 'Waiting for Google Search Console',
      } as never,
      { gscSetup: gscSetup.value },
    )

    expect(link.setup).toEqual({
      verb: 'Reconnect',
      tooltip: 'Search Console needs reconnecting to resume data collection',
      tone: 'warning',
    })
    expect(link.pending).toBe(false)
    expect(link.pendingTooltip).toBeUndefined()
  })
})
