import { beforeEach, expect, it, vi } from 'vitest'
import { computed, ref } from 'vue'

const status = vi.hoisted(() => ({
  syncStatus: 'error' as string | null,
  lastError: 'registered-host-onboarding-failed' as string | null,
  daysSynced: 0,
  hasMinimumData: false,
}))

vi.mock('./useProGscStatus', () => ({
  useProGscStatus: () => ({
    data: computed(() => ({ syncStatus: status.syncStatus, lastError: status.lastError, daysSynced: status.daysSynced })),
    isNotConnected: ref(false),
    isTokenRevoked: ref(false),
    hasError: ref(false),
    error: ref(null),
    isProcessing: ref(false),
    hasSyncError: computed(() => status.syncStatus === 'error' || !!status.lastError),
    hasMinimumData: computed(() => status.hasMinimumData),
    isFullySynced: ref(false),
    daysSynced: computed(() => status.daysSynced),
  }),
}))
vi.stubGlobal('useUserSession', () => ({ session: ref({ gscConnected: true }) }))

const { useGscFeatureDataState } = await import('./useGscFeatureDataState')

beforeEach(() => {
  status.syncStatus = 'error'
  status.lastError = 'registered-host-onboarding-failed'
  status.daysSynced = 0
  status.hasMinimumData = false
})

// A failed first sync read as `partial`, the state of a Site still filling
// its history, so no surface said the sync had stopped.
it('reads a failed first sync as an error, never as partial data', () => {
  const state = useGscFeatureDataState(ref('site-1'))
  expect(state.value.status).toBe('error')
  expect(state.value.status === 'error' && (state.value.error as Error).message).toBe('The first sync could not finish')
})

it('keeps partial for a Site that has synced days but not enough data yet', () => {
  status.daysSynced = 3
  expect(useGscFeatureDataState(ref('site-1')).value).toEqual({ status: 'partial', missing: ['historical-data'] })
})
