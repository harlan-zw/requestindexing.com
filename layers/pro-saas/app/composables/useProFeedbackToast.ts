import type { FeedbackIntent } from '@nuxtseo/pro-shell/shared/contracts'
import type { ComputedRef, Ref } from 'vue'
import { computed, onMounted, onUnmounted } from 'vue'
import { pushClientError, sanitizeClientDiagnosticText } from '../utils/client-error-buffer'

export interface ProFeedbackOpenContext {
  readonly intent?: FeedbackIntent
  readonly path?: string
  readonly siteId?: string
}

export interface ProFeedbackState {
  open: boolean
  intent: FeedbackIntent | undefined
  path: string | undefined
  siteId: string | undefined
  openCount: number
}

export interface ToastBugReportInput {
  readonly title?: string
  readonly description?: string
}

export type ToastBugReportHandler = (toast: ToastBugReportInput) => void

export function useProFeedbackState(): Ref<ProFeedbackState> {
  return useState<ProFeedbackState>('pro:feedback', () => ({
    open: false,
    intent: undefined,
    path: undefined,
    siteId: undefined,
    openCount: 0,
  }))
}

export function openProFeedbackState(state: Ref<ProFeedbackState>, context?: ProFeedbackOpenContext): void {
  state.value = {
    open: true,
    intent: context?.intent,
    path: context?.path,
    siteId: context?.siteId,
    openCount: state.value.openCount + 1,
  }
}

/**
 * Sanitizes each toast field independently and joins with ` | ` so secret
 * key-value patterns (`token:`, `password:`, etc.) cannot cross the field
 * boundary when diagnostics are re-sanitized on the client or server.
 */
export function formatToastBugDiagnostic(toast: ToastBugReportInput): string {
  return [toast.title, toast.description]
    .map(part => typeof part === 'string' ? sanitizeClientDiagnosticText(part) : '')
    .filter(Boolean)
    .join(' | ')
}

export function recordToastBugError(toast: ToastBugReportInput): void {
  const message = formatToastBugDiagnostic(toast)
  if (message)
    pushClientError('toast', message)
}

/**
 * Tracks mounted dashboard feedback drawer hosts so the shared root toaster
 * offers a Report bug action only while a drawer is mounted to handle it.
 */
export function registerProFeedbackDrawerHost(): void {
  const drawerHosts = useState<number>('pro:feedback:hosts', () => 0)
  let registered = false

  onMounted(() => {
    if (registered)
      return
    registered = true
    drawerHosts.value += 1
  })

  onUnmounted(() => {
    if (!registered)
      return
    registered = false
    drawerHosts.value = Math.max(0, drawerHosts.value - 1)
  })
}

/**
 * Returns the Report bug handler for `UiToaster` while a signed-in visitor is
 * on a surface with a mounted feedback drawer, and `undefined` everywhere else.
 */
export function useToastBugReporter(): ComputedRef<ToastBugReportHandler | undefined> {
  const { loggedIn } = useUserSession()
  const drawerHosts = useState<number>('pro:feedback:hosts', () => 0)
  const state = useProFeedbackState()

  function reportToastBug(toast: ToastBugReportInput) {
    recordToastBugError(toast)
    openProFeedbackState(state, { intent: 'bug' })
  }

  return computed(() => (loggedIn.value && drawerHosts.value > 0) ? reportToastBug : undefined)
}
