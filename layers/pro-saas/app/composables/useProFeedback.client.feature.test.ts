import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, createApp, defineComponent, h, nextTick, ref, watch } from 'vue'
import { feedbackHistorySeenKey, useProFeedback } from './useProFeedback'

const apps: ReturnType<typeof createApp>[] = []
const stateMap = new Map<string, ReturnType<typeof ref>>()
const session = ref<{ user?: { id: number } } | null>(null)
const loggedIn = computed(() => Boolean(session.value?.user?.id))
const proFetch = vi.fn()

function flush() {
  return Promise.resolve().then(() => nextTick())
}

function mountComposable() {
  let api!: ReturnType<typeof useProFeedback>
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp(defineComponent({
    setup() {
      api = useProFeedback()
      return () => h('div')
    },
  }))
  app.mount(host)
  apps.push(app)
  return api
}

beforeEach(() => {
  localStorage.clear()
  stateMap.clear()
  proFetch.mockReset()
  session.value = { user: { id: 7 } }
  Object.assign(globalThis, {
    computed,
    watch,
    useState: <T>(key: string, init: () => T) => {
      let entry = stateMap.get(key)
      if (!entry) {
        entry = ref(init())
        stateMap.set(key, entry)
      }
      return entry
    },
    useProFetch: () => proFetch,
    useUserSession: () => ({ loggedIn, session }),
  })
})

afterEach(() => {
  apps.splice(0).forEach(app => app.unmount())
  document.body.innerHTML = ''
  localStorage.clear()
})

describe('useProFeedback', () => {
  it('scopes history-seen localStorage timestamps per userId so unread badges do not leak across accounts', async () => {
    const updatedItem = {
      id: '1',
      path: '/pro/dashboard',
      comment: 'Bug report',
      intent: 'bug' as const,
      sentiment: null,
      createdAt: '2026-12-01T10:00:00.000Z',
      resolution: 'fixed' as const,
      resolutionNote: 'Fixed now.',
      resolvedAt: '2026-12-02T10:00:00.000Z',
    }
    proFetch.mockResolvedValue({ items: [updatedItem], hasMore: false })

    const api = mountComposable()
    await flush()

    await api.loadHistory()
    expect(api.unreadCount.value).toBe(1)

    api.markHistorySeen('2026-12-03T00:00:00.000Z')
    await flush()

    expect(api.unreadCount.value).toBe(0)
    expect(localStorage.getItem(feedbackHistorySeenKey(7))).toBe('2026-12-03T00:00:00.000Z')
    expect(localStorage.getItem(feedbackHistorySeenKey(8))).toBeNull()

    // Switch to account 8: user 7's seen timestamp must not suppress user 8's unread updates.
    session.value = { user: { id: 8 } }
    await flush()
    expect(api.unreadCount.value).toBe(0)

    await api.loadHistory()
    await flush()
    expect(api.unreadCount.value).toBe(1)
  })

  it('stores nothing and reports zero unread when signed out', async () => {
    session.value = null
    const api = mountComposable()
    await flush()

    api.markHistorySeen('2026-12-03T00:00:00.000Z')
    await flush()

    expect(api.unreadCount.value).toBe(0)
    expect(localStorage.length).toBe(0)
  })
})
