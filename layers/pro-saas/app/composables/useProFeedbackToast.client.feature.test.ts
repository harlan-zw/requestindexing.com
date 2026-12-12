import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, createApp, defineComponent, h, nextTick, ref, watch } from 'vue'
import { sanitizeClientErrorEntries } from '../../shared/client-diagnostics'
import { clearClientErrors, getRecentClientErrors } from '../utils/client-error-buffer'
import { useProFeedback } from './useProFeedback'
import {
  formatToastBugDiagnostic,
  registerProFeedbackDrawerHost,
  useToastBugReporter,
} from './useProFeedbackToast'

const apps: ReturnType<typeof createApp>[] = []
const stateMap = new Map<string, ReturnType<typeof ref>>()
const session = ref<{ user?: { id: number } } | null>(null)
const loggedIn = computed(() => Boolean(session.value?.user?.id))
const proFetch = vi.fn()

function mountSetup<T>(setupFn: () => T) {
  let result!: T
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp(defineComponent({
    setup() {
      result = setupFn()
      return () => h('div')
    },
  }))
  app.mount(host)
  apps.push(app)
  return {
    result,
    unmount() {
      app.unmount()
      host.remove()
    },
  }
}

beforeEach(() => {
  localStorage.clear()
  stateMap.clear()
  clearClientErrors()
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
  clearClientErrors()
})

describe('formatToastBugDiagnostic', () => {
  it.each([
    [
      'joins title and description',
      { title: 'Sync failed', description: 'Google returned 503.' },
      'Sync failed | Google returned 503.',
    ],
    [
      'keeps title alone when description is missing or blank',
      { title: 'Permission denied', description: '   ' },
      'Permission denied',
    ],
    [
      'keeps description alone when title is missing',
      { description: 'Try again in a moment.' },
      'Try again in a moment.',
    ],
    [
      'returns empty string when both fields are empty',
      { title: '  ', description: '' },
      '',
    ],
    [
      'sanitizes URLs, tokens, and emails per field without eating the separator',
      {
        title: 'Failed on https://alice:pw@requestindexing.com/pro?token=secret',
        description: 'Retry for bob@example.com with gsc_live_123456',
      },
      'Failed on https://requestindexing.com/pro | Retry for [redacted] with [redacted]',
    ],
    [
      'sanitizes a trailing secret key-value in the title without eating the separator',
      {
        title: 'Rejected token=abc123',
        description: 'Sign in again.',
      },
      'Rejected token=[redacted] | Sign in again.',
    ],
    [
      'preserves description when title ends with a secret keyword and still redacts real secrets',
      {
        title: 'Refresh token',
        description: 'Data not found',
      },
      'Refresh token | Data not found',
    ],
    [
      'redacts real secret key-values inside title and description while keeping both segments',
      {
        title: 'Refresh token api_key=xyz',
        description: 'Check password=topsecret before retry',
      },
      'Refresh token api_key=[redacted] | Check password=[redacted] before retry',
    ],
  ])('%s', (_label, input, expected) => {
    expect(formatToastBugDiagnostic(input)).toBe(expected)
  })
})

describe('useToastBugReporter', () => {
  it('returns undefined when no feedback drawer host is mounted, even while signed in', () => {
    const { result: reporter } = mountSetup(() => useToastBugReporter())
    expect(reporter.value).toBeUndefined()
  })

  it('returns undefined when signed out, even while a drawer host is mounted', () => {
    session.value = null
    mountSetup(() => registerProFeedbackDrawerHost())
    const { result: reporter } = mountSetup(() => useToastBugReporter())
    expect(reporter.value).toBeUndefined()
  })

  it('records sanitized toast text in the client error buffer and opens feedback with bug intent', () => {
    mountSetup(() => registerProFeedbackDrawerHost())
    const { result: feedback } = mountSetup(() => useProFeedback())
    const { result: reporter } = mountSetup(() => useToastBugReporter())

    // Pre-populate stale drawer context from an earlier open so we verify toast reporting resets it.
    feedback.open({ intent: 'improvement', path: '/pro/dashboard/old', siteId: 'site_old' })
    feedback.isOpen.value = false

    expect(reporter.value).toBeTypeOf('function')
    reporter.value!({
      title: 'Sync failed for alice@example.com',
      description: 'GET https://requestindexing.com/api/pro/sites?token=secret failed',
    })

    expect(getRecentClientErrors()).toEqual([
      '[toast] Sync failed for [redacted] | GET https://requestindexing.com/api/pro/sites failed',
    ])
    expect(feedback.isOpen.value).toBe(true)
    expect(feedback.intent.value).toBe('bug')
    expect(feedback.path.value).toBeUndefined()
    expect(feedback.siteId.value).toBeUndefined()
  })

  it.each([
    ['Refresh token', 'Data not found'],
    ['Reset password', 'Link expired'],
    ['Rotate secret', 'Try again'],
    ['Invalid api_key', 'Missing scope'],
  ])('does not falsely redact the description when the toast title ends with %s', (title, description) => {
    mountSetup(() => registerProFeedbackDrawerHost())
    const { result: reporter } = mountSetup(() => useToastBugReporter())

    reporter.value!({ title, description })

    const recorded = getRecentClientErrors()
    expect(recorded).toEqual([`[toast] ${title} | ${description}`])
    expect(sanitizeClientErrorEntries(recorded)).toEqual(recorded)
  })

  it('produces a fresh drawer context reference when Report bug is clicked while the drawer is already open', async () => {
    mountSetup(() => registerProFeedbackDrawerHost())
    const { result: feedback } = mountSetup(() => useProFeedback())
    const { result: reporter } = mountSetup(() => useToastBugReporter())

    const drawerContext = computed(() => feedback.resolveContext({ path: '/pro/dashboard', siteId: 'site_1' }))
    const observedContexts: Array<{ intent?: string, errors: string[] }> = []

    mountSetup(() => {
      watch([feedback.isOpen, drawerContext], ([isOpen, nextContext], prev) => {
        if (!isOpen)
          return
        const [wasOpen, prevContext] = prev ?? []
        if (wasOpen && nextContext === prevContext)
          return
        observedContexts.push({ intent: nextContext.intent, errors: getRecentClientErrors() })
      }, { immediate: true })
    })

    // First toast opens the drawer with bug intent.
    reporter.value!({ title: 'Sync failed', description: 'Timeout' })
    await nextTick()
    const firstContext = drawerContext.value
    expect(firstContext).toEqual({ path: '/pro/dashboard', intent: 'bug', siteId: 'site_1' })
    expect(observedContexts).toEqual([
      { intent: 'bug', errors: ['[toast] Sync failed | Timeout'] },
    ])

    // Second toast while the drawer is already open on bug intent must still yield a fresh context reference.
    reporter.value!({ title: 'Refresh token', description: 'Data not found' })
    await nextTick()
    expect(drawerContext.value).not.toBe(firstContext)
    expect(drawerContext.value).toEqual({ path: '/pro/dashboard', intent: 'bug', siteId: 'site_1' })
    expect(observedContexts).toEqual([
      { intent: 'bug', errors: ['[toast] Sync failed | Timeout'] },
      { intent: 'bug', errors: ['[toast] Sync failed | Timeout', '[toast] Refresh token | Data not found'] },
    ])
  })

  it('opens the feedback drawer with bug intent without pushing an empty client error when toast text is blank', () => {
    mountSetup(() => registerProFeedbackDrawerHost())
    const { result: feedback } = mountSetup(() => useProFeedback())
    const { result: reporter } = mountSetup(() => useToastBugReporter())

    reporter.value!({ title: '  ', description: undefined })

    expect(getRecentClientErrors()).toEqual([])
    expect(feedback.isOpen.value).toBe(true)
    expect(feedback.intent.value).toBe('bug')
  })

  it('toggles availability reactively across drawer mount overlap, unmount, and sign-out', async () => {
    const { result: reporter } = mountSetup(() => useToastBugReporter())
    expect(reporter.value).toBeUndefined()

    const firstHost = mountSetup(() => registerProFeedbackDrawerHost())
    expect(reporter.value).toBeTypeOf('function')

    // Overlapping mount (for example during a layout swap) stays active until all hosts unmount.
    const secondHost = mountSetup(() => registerProFeedbackDrawerHost())
    firstHost.unmount()
    await nextTick()
    expect(reporter.value).toBeTypeOf('function')

    // Signing out immediately disables the Report bug button.
    session.value = null
    await nextTick()
    expect(reporter.value).toBeUndefined()

    session.value = { user: { id: 7 } }
    await nextTick()
    expect(reporter.value).toBeTypeOf('function')

    // Navigating away from the dashboard unmounts the last drawer host.
    secondHost.unmount()
    await nextTick()
    expect(reporter.value).toBeUndefined()
  })
})
