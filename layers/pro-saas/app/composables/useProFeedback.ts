// The dashboard's Send feedback drawer (`ProShellFeedbackDrawer`): one open
// state for every place that opens it (the page header, the user menu), and
// the submit adapter that posts a report to `/api/pro/feedback`.
import type { FeedbackHistoryItem, FeedbackHistoryResponse, FeedbackSubmitInput } from '@nuxtseo/pro-shell/shared/contracts'
import type { FeedbackDrawerContext, FeedbackHistoryAdapter, FeedbackHistoryResult, FeedbackSubmitAdapter, FeedbackSubmitResult } from '@nuxtseo/pro-shell/shared/feedback'
import type { DashboardFeedbackWrite } from '#layers/pro-saas/server/utils/dashboard-feedback'
import type { ProFeedbackOpenContext } from './useProFeedbackToast'
import { countUnreadFeedbackUpdates } from '@nuxtseo/pro-shell/shared/feedback'
import { useLocalStorage } from '@vueuse/core'
import { readProErrorMessage } from '#layers/pro-saas/shared/errors'
import { openProFeedbackState, registerProFeedbackDrawerHost, useProFeedbackState } from './useProFeedbackToast'

export const FEEDBACK_HISTORY_SEEN_PREFIX = 'requestindexing:feedback-history-seen-v1'

export function feedbackHistorySeenKey(userId: string | number): string {
  return `${FEEDBACK_HISTORY_SEEN_PREFIX}:${userId}`
}

const SENT: FeedbackSubmitResult = { _tag: 'Sent' }

export function useProFeedback() {
  const state = useProFeedbackState()
  const historyItems = useState<readonly FeedbackHistoryItem[]>('pro:feedback:items', () => [])
  const historyPrefetchedUserId = useState<string | null>('pro:feedback:prefetched-user', () => null)
  const proFetch = useProFetch()
  const { loggedIn, session } = useUserSession()

  const userId = computed(() => session.value?.user?.id != null ? String(session.value.user.id) : null)
  const historySeenKey = computed(() => userId.value ? feedbackHistorySeenKey(userId.value) : `${FEEDBACK_HISTORY_SEEN_PREFIX}:anonymous`)
  const historySeenAt = useLocalStorage<string | null>(historySeenKey, null, { initOnMounted: true, writeDefaults: false })

  watch(userId, (next, prev) => {
    if (next === prev)
      return
    historyItems.value = []
    historyPrefetchedUserId.value = null
  })

  function open(context?: ProFeedbackOpenContext) {
    openProFeedbackState(state, context)
  }

  const submit: FeedbackSubmitAdapter = (input: FeedbackSubmitInput) =>
    proFetch<DashboardFeedbackWrite>('/api/pro/feedback', { method: 'POST', body: input })
      .then((write): FeedbackSubmitResult => write._tag === 'Recorded' ? SENT : { _tag: 'Failed', message: null })
      .catch((error: unknown): FeedbackSubmitResult => ({ _tag: 'Failed', message: readProErrorMessage(error) }))

  const loadHistory: FeedbackHistoryAdapter = () => {
    const targetUserId = userId.value
    return proFetch<FeedbackHistoryResponse>('/api/pro/feedback')
      .then((data): FeedbackHistoryResult => {
        if (userId.value === targetUserId)
          historyItems.value = data.items
        return { _tag: 'Loaded', items: data.items, hasMore: data.hasMore }
      })
      .catch((error: unknown): FeedbackHistoryResult => ({ _tag: 'Failed', message: readProErrorMessage(error) }))
  }

  function prefetchUnread() {
    const targetUserId = userId.value
    if (!import.meta.client || !loggedIn.value || !targetUserId || historyPrefetchedUserId.value === targetUserId)
      return
    historyPrefetchedUserId.value = targetUserId
    void proFetch<FeedbackHistoryResponse>('/api/pro/feedback')
      .then((data) => {
        if (userId.value === targetUserId)
          historyItems.value = data.items
      })
      .catch(() => {
        // Non-blocking unread badge check; opening the drawer retries with full error surfacing.
        if (historyPrefetchedUserId.value === targetUserId)
          historyPrefetchedUserId.value = null
      })
  }

  const unreadCount = computed(() => userId.value ? countUnreadFeedbackUpdates(historyItems.value, historySeenAt.value) : 0)

  function markHistorySeen(seenAt: string) {
    if (!userId.value)
      return
    if (!historySeenAt.value || Date.parse(seenAt) > Date.parse(historySeenAt.value))
      historySeenAt.value = seenAt
  }

  const isOpen = computed({
    get: () => state.value.open,
    set: (value: boolean) => { state.value = { ...state.value, open: value } },
  })
  const intent = computed(() => state.value.intent)
  const path = computed(() => state.value.path)
  const siteId = computed(() => state.value.siteId)
  const openCount = computed(() => state.value.openCount)

  function resolveContext(fallback: { readonly path: string, readonly siteId?: string }): FeedbackDrawerContext {
    // Track openCount so repeat open() calls with unchanged fields still yield a
    // fresh FeedbackDrawerContext reference for ProShellFeedbackDrawer's watcher.
    void openCount.value
    const resolvedSiteId = siteId.value ?? fallback.siteId
    return {
      path: path.value ?? fallback.path,
      intent: intent.value,
      ...(resolvedSiteId ? { siteId: resolvedSiteId } : {}),
    }
  }

  return {
    isOpen,
    intent,
    path,
    siteId,
    resolveContext,
    open,
    submit,
    loadHistory,
    unreadCount,
    markHistorySeen,
    prefetchUnread,
    registerDrawerHost: registerProFeedbackDrawerHost,
  }
}
