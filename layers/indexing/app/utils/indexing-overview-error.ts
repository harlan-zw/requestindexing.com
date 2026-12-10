import { isGscdumpV1Error } from '@gscdump/sdk/v1'
import { parseGscdumpError } from '#layers/pro-gsc/app/composables/_gscdump-error'

export type IndexingOverviewErrorKind = 'diagnosis' | 'sitemap' | 'coverage' | 'sitemap-collection'
export type IndexingOverviewErrorAction = 'retry' | 'refresh' | 'reconnect' | 'sign-in'

function errorTexts(error: unknown): string[] {
  if (!error || typeof error !== 'object')
    return []
  const record = error as Record<string, unknown>
  const texts: string[] = []
  for (const key of ['statusMessage', 'message', 'code']) {
    const value = record[key]
    if (typeof value === 'string' && value.length > 0)
      texts.push(value)
  }
  const data = record.data
  if (data && typeof data === 'object') {
    const dataRecord = data as Record<string, unknown>
    for (const key of ['message', 'code', 'statusMessage']) {
      const value = dataRecord[key]
      if (typeof value === 'string' && value.length > 0)
        texts.push(value)
    }
  }
  return texts
}

function isIntegrationAuthError(error: unknown): boolean {
  if (isGscdumpV1Error(error)) {
    if (error.code !== 'response_validation' && error.code !== 'protocol_error')
      return true
  }
  const combined = errorTexts(error).join(' ').toLowerCase()
  return combined.includes('gscdump_api_key_missing')
    || combined.includes('needs_reauth')
    || combined.includes('invalid_grant')
}

export interface IndexingOverviewErrorInput {
  kind: IndexingOverviewErrorKind
  error: unknown
  hasSnapshot: boolean
  online: boolean
  retryAttempts: number
}

export interface IndexingOverviewErrorView {
  title: string
  description: string
  action: IndexingOverviewErrorAction
  actionLabel: string
}

function titleFor(kind: IndexingOverviewErrorKind): string {
  switch (kind) {
    case 'diagnosis':
      return 'Indexing diagnosis failed to load'
    case 'sitemap':
      return 'Sitemap evidence failed to load'
    case 'sitemap-collection':
      return 'Latest sitemap collection failed'
    case 'coverage':
      return 'Indexing coverage failed to load'
  }
}

/**
 * Pure presentation model for Indexing Overview load failures. Surfaces the
 * underlying cause (browser/ad-blocker block, offline, expired auth, rate
 * limit) and escalates guidance after a failed manual retry so the Retry
 * control never feels inert.
 */
export function resolveIndexingOverviewError(input: IndexingOverviewErrorInput): IndexingOverviewErrorView {
  const title = titleFor(input.kind)

  if (input.kind === 'sitemap-collection') {
    return {
      title,
      description: input.hasSnapshot
        ? 'Showing the last available indexing evidence. Refresh status to check for changes.'
        : 'Sitemap collection failed. Refresh status to check for changes.',
      action: 'refresh',
      actionLabel: 'Refresh status',
    }
  }

  const parsed = input.error ? parseGscdumpError(input.error, { online: input.online }) : null

  if (parsed?.code === 'AUTH') {
    if (parsed.status === 403) {
      return {
        title,
        description: input.hasSnapshot
          ? 'Showing the last available indexing evidence. You do not have access to refresh this Site.'
          : 'You do not have access to this Site\'s indexing evidence.',
        action: 'retry',
        actionLabel: 'Retry loading',
      }
    }
    if (isIntegrationAuthError(input.error)) {
      return {
        title,
        description: input.hasSnapshot
          ? 'Showing the last available indexing evidence. Reconnect Search Console to refresh it.'
          : 'Search Console authentication expired. Reconnect Search Console to load indexing evidence.',
        action: 'reconnect',
        actionLabel: 'Reconnect Search Console',
      }
    }
    return {
      title,
      description: input.hasSnapshot
        ? 'Showing the last available indexing evidence. Your session expired. Sign in again to refresh it.'
        : 'Your session expired. Sign in again to load indexing evidence.',
      action: 'sign-in',
      actionLabel: 'Sign in',
    }
  }

  if (parsed?.code === 'NETWORK') {
    if (!input.online) {
      return {
        title,
        description: input.hasSnapshot
          ? 'Showing the last available indexing evidence. You are offline. Reconnect and retry.'
          : 'You are offline. Reconnect to the internet, then retry.',
        action: 'retry',
        actionLabel: 'Retry loading',
      }
    }
    if (input.retryAttempts >= 1) {
      return {
        title,
        description: 'The retry could not reach Request Indexing. Pause ad blockers or privacy extensions (such as AdGuard) for this site, then retry.',
        action: 'retry',
        actionLabel: 'Retry loading',
      }
    }
    return {
      title,
      description: input.hasSnapshot
        ? 'Showing the last available indexing evidence. Could not reach Request Indexing. Check your connection, or pause ad blockers and privacy extensions for this site.'
        : 'Could not reach Request Indexing. Check your connection, or pause ad blockers and privacy extensions for this site, then retry.',
      action: 'retry',
      actionLabel: 'Retry loading',
    }
  }

  if (parsed && (parsed.code === 'RATE_LIMIT' || parsed.code === 'PROVISIONING' || parsed.code === 'HOST_MISMATCH' || parsed.code === 'PERMISSION' || parsed.code === 'REFUSED')) {
    return {
      title,
      description: input.hasSnapshot
        ? `Showing the last available indexing evidence. ${parsed.message}`
        : parsed.message,
      action: 'retry',
      actionLabel: 'Retry loading',
    }
  }

  if (input.retryAttempts >= 1) {
    return {
      title,
      description: input.hasSnapshot
        ? 'Showing the last available indexing evidence. Retry failed again. Wait a moment and try again, or reload the page.'
        : 'Retry failed again. Wait a moment and try again, or reload the page.',
      action: 'retry',
      actionLabel: 'Retry loading',
    }
  }

  return {
    title,
    description: input.hasSnapshot
      ? 'Showing the last available indexing evidence. Retry to refresh it.'
      : 'Required indexing evidence could not be loaded. Retry to rebuild the diagnosis.',
    action: 'retry',
    actionLabel: 'Retry loading',
  }
}
