import type { Ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, effectScope, nextTick, ref, toValue } from 'vue'

const lifecycle = vi.hoisted(() => ({ read: vi.fn(), site: null as unknown as Ref<{ publicId: string, gscdumpSiteId: string | null, gscdumpSiteUrl: string | null, syncStatus?: string | null }> }))
// The realtime plugin bumps a gscdump Site's token on each durable lifecycle event.
const invalidation = vi.hoisted(() => ({ map: null as unknown as Ref<Record<string, number>> }))

vi.mock('#layers/pro-saas/app/composables/useProSiteInjection', () => ({
  useProSiteInjection: () => ({ site: lifecycle.site }),
}))

vi.mock('../internal/composables/useGscInvalidation', () => ({
  useGscInvalidationMap: () => invalidation.map,
  useGscSiteInvalidation: (siteId: unknown) => computed(() => invalidation.map.value[toValue(siteId as string)] ?? 0),
}))

Object.assign(globalThis, { useProFetch: () => lifecycle.read })

const { useProGscStatus } = await import('./useProGscStatus')

let scope: ReturnType<typeof effectScope>
function useStatus() {
  return scope.run(() => useProGscStatus('ri_1'))!
}
beforeEach(() => {
  scope = effectScope()
  const nuxtApp = { runWithContext: <T>(callback: () => T): T => callback() }
  vi.stubGlobal('useNuxtApp', () => nuxtApp)
  lifecycle.read.mockReset()
  invalidation.map = ref({})
  lifecycle.site = ref({ publicId: 'ri_1', gscdumpSiteId: 's_linked', gscdumpSiteUrl: 'sc-domain:example.com' })
})

afterEach(() => {
  scope.stop()
  vi.unstubAllGlobals()
})

describe('useProGscStatus', () => {
  it('exposes the authoritative indexing phase independently of completed task progress', async () => {
    lifecycle.read.mockResolvedValue({ site: {
      analytics: { status: 'queryable_live', queryable: true, sourceMode: 'live', progress: { completed: 668, failed: 0, total: 668, percent: 100 }, syncedRange: { oldest: null, newest: null } },
      indexing: { status: 'waiting_for_sitemaps', progress: { completed: 1, failed: 0, total: 1, percent: 100 } },
      sitemaps: { status: 'discovering' },
      latestError: null,
      hold: null,
    } })
    const status = useStatus()
    await status.refresh()
    expect(status.data.value).toMatchObject({ indexingStatus: 'waiting_for_sitemaps', indexing: { completed: 1, total: 1 } })
  })

  it.each(['discovering', 'syncing', 'none_found', 'ready', 'failed'])('exposes authoritative sitemap status %s to the page', async (sitemapStatus) => {
    lifecycle.read.mockResolvedValue({ site: {
      analytics: { status: 'syncing', queryable: false, sourceMode: 'none', progress: { completed: 12, failed: 0, total: 668, percent: 2 }, syncedRange: { oldest: null, newest: null } },
      indexing: { status: 'discovering', progress: { completed: 0, failed: 0, total: 0, percent: 0 } },
      sitemaps: { status: sitemapStatus },
      latestError: null,
      hold: null,
    } })
    const status = useStatus()
    await status.refresh()
    expect(status.data.value?.sitemapStatus).toBe(sitemapStatus)
  })

  it('clears the linked Search Console property when the next Site read fails', async () => {
    lifecycle.read.mockResolvedValueOnce({ site: {
      gscPropertyUrl: 'https://example.com/docs/',
      analytics: { status: 'ready', queryable: true, sourceMode: 'server', progress: { completed: 1, failed: 0, total: 1, percent: 100 }, syncedRange: { oldest: null, newest: null } },
      indexing: { status: 'idle', progress: { completed: 0, failed: 0, total: 0, percent: 0 } },
      sitemaps: { status: 'idle' },
      latestError: null,
      hold: null,
    } }).mockRejectedValueOnce(new Error('Unavailable'))
    const status = useStatus()
    await status.refresh()
    expect(status.data.value?.gscPropertyUrl).toBe('https://example.com/docs/')
    lifecycle.site.value.gscdumpSiteId = 's_other'
    await status.refresh()
    expect(status.data.value?.gscPropertyUrl).toBeNull()
    expect(status.isReady.value).toBe(false)
    expect(status.data.value?.syncProgress).toBe(null)
    expect(status.hasError.value).toBe(true)
  })

  it('keeps readable import progress after a failed lifecycle poll and recovers', async () => {
    const site = {
      analytics: { status: 'queryable_partial', queryable: true, sourceMode: 'server', progress: { completed: 7, failed: 0, total: 668, percent: 1 }, syncedRange: { oldest: null, newest: null } },
      indexing: { status: 'idle', progress: { completed: 0, failed: 0, total: 0, percent: 0 } },
      sitemaps: { status: 'idle' },
      latestError: null,
      hold: null,
    }
    lifecycle.read.mockResolvedValueOnce({ site })
      .mockRejectedValueOnce(new Error('Lifecycle unavailable'))
      .mockResolvedValueOnce({ site: { ...site, analytics: { ...site.analytics, status: 'ready', progress: { completed: 668, failed: 0, total: 668, percent: 100 } } } })
    const status = useStatus()
    await status.refresh()
    await status.refresh()
    expect(status.hasError.value).toBe(true)
    expect(status.isReady.value).toBe(true)
    expect(status.isProcessing.value).toBe(true)
    expect(status.data.value?.syncProgress).toEqual({ percent: 1, completed: 7, total: 668 })
    await status.refresh()
    expect(status.hasError.value).toBe(false)
    expect(status.isFullySynced.value).toBe(true)
    expect(status.isProcessing.value).toBe(false)
  })

  // A failed read says nothing about the link. Reading it as "not connected"
  // put the sample overlay and its connect button on a linked Site (UX replay A5).
  it('keeps a linked Site connected when the lifecycle read fails', async () => {
    lifecycle.read.mockRejectedValue(Object.assign(new Error('Not registered with gscdump'), { statusCode: 400 }))
    const status = useStatus()
    await status.refresh()
    expect(status.hasError.value).toBe(true)
    expect(status.isNotConnected.value).toBe(false)
    expect(status.isLifecycleSettled.value).toBe(true)
  })

  it('settles when the lifecycle does not list the Site', async () => {
    lifecycle.read.mockResolvedValue({ site: null })
    const status = useStatus()
    expect(status.isLifecycleSettled.value).toBe(false)
    await status.refresh()
    expect(status.isLifecycleSettled.value).toBe(true)
    expect(status.isProcessing.value).toBe(false)
  })

  it('does not call a readable one-percent import complete', async () => {
    lifecycle.read.mockResolvedValue({ site: {
      analytics: { status: 'queryable_partial', queryable: true, sourceMode: 'server', progress: { completed: 7, failed: 0, total: 668, percent: 1 }, syncedRange: { oldest: null, newest: null } },
      indexing: { status: 'idle', progress: { completed: 0, failed: 0, total: 0, percent: 0 } },
      sitemaps: { status: 'idle' },
      latestError: null,
      hold: null,
    } })
    const status = useStatus()
    await status.refresh()
    expect(status.isReady.value).toBe(true)
    expect(status.isFullySynced.value).toBe(false)
    expect(status.isProcessing.value).toBe(true)
    expect(status.data.value?.syncStatus).toBe('syncing')
    expect(status.data.value?.syncProgress).toEqual({ percent: 1, completed: 7, total: 668 })
  })

  it('waits for readable data even after sixty tasks finish', async () => {
    lifecycle.read.mockResolvedValue({ site: {
      analytics: { status: 'syncing', queryable: false, sourceMode: 'none', progress: { completed: 60, failed: 0, total: 668, percent: 9 }, syncedRange: { oldest: null, newest: null } },
      indexing: { status: 'idle', progress: { completed: 0, failed: 0, total: 0, percent: 0 } },
      sitemaps: { status: 'idle' },
      latestError: null,
      hold: null,
    } })
    const status = useStatus()
    await status.refresh()
    expect(status.isReady.value).toBe(false)
    expect(status.isFullySynced.value).toBe(false)
    expect(status.isProcessing.value).toBe(true)
  })

  it('re-reads the status once when gscdump signals a change for the Site', async () => {
    lifecycle.read.mockResolvedValue({ site: null })
    const status = useStatus()
    await status.refresh()
    expect(lifecycle.read).toHaveBeenCalledTimes(1)

    invalidation.map.value = { s_other: 1 }
    await nextTick()
    expect(lifecycle.read).toHaveBeenCalledTimes(1)

    invalidation.map.value = { s_other: 1, s_linked: 1 }
    await nextTick()
    expect(lifecycle.read).toHaveBeenCalledTimes(2)
  })

  it('reads a held Site as not syncing, so no progress bar says a sync is starting', async () => {
    lifecycle.read.mockResolvedValue({ site: {
      analytics: { status: 'queued', queryable: false, sourceMode: 'none', progress: { completed: 0, failed: 0, total: 0, percent: 0 }, syncedRange: { oldest: null, newest: null } },
      indexing: { status: 'idle', progress: { completed: 0, failed: 0, total: 0, percent: 0 } },
      sitemaps: { status: 'idle' },
      latestError: null,
      hold: 'size_limit',
    } })
    const status = useStatus()
    await status.refresh()
    expect(status.data.value?.syncStatus).toBe('pending')
    expect(status.isProcessing.value).toBe(false)
  })

  it('distinguishes a refused Site link from an unconnected account', () => {
    lifecycle.site.value = { publicId: 'ri_refused', gscdumpSiteId: null, gscdumpSiteUrl: null, syncStatus: 'refused' }
    const status = useStatus()
    expect(status.isRefused.value).toBe(true)

    lifecycle.site.value = { publicId: 'ri_unlinked', gscdumpSiteId: null, gscdumpSiteUrl: null, syncStatus: 'idle' }
    expect(status.isRefused.value).toBe(false)
  })

  it('marks a null-status unlinked Site as awaiting link when the account already has a usable Search Console grant', () => {
    const session = ref<{ user?: { id: number }, gscdumpConnected?: boolean, gscdumpAccountStatus?: string | null }>({
      user: { id: 1 },
      gscdumpConnected: true,
      gscdumpAccountStatus: 'ready',
    })
    vi.stubGlobal('useUserSession', () => ({ session, loggedIn: ref(true) }))
    lifecycle.site.value = { publicId: 'ri_waiting', gscdumpSiteId: null, gscdumpSiteUrl: null, syncStatus: null }
    const status = useStatus()
    expect(status.isAwaitingLink.value).toBe(true)
    expect(status.isRefused.value).toBe(false)

    // Needs reauth is not a usable grant.
    session.value = { user: { id: 1 }, gscdumpConnected: true, gscdumpAccountStatus: 'reauth_required' }
    expect(status.isAwaitingLink.value).toBe(false)

    // Unconnected account is not awaiting link.
    session.value = { user: { id: 1 }, gscdumpConnected: false, gscdumpAccountStatus: null }
    expect(status.isAwaitingLink.value).toBe(false)
  })
})
