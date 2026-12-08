import { parseGscdumpError } from '#layers/pro-gsc/app/composables/_gscdump-error'

export type IndexingOverviewErrorKind = 'diagnosis' | 'sitemap' | 'coverage' | 'sitemap-collection'
export type IndexingOverviewErrorAction = 'retry' | 'refresh' | 'reconnect'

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
    return {
      title,
      description: input.hasSnapshot
        ? 'Showing the last available indexing evidence. Reconnect Search Console to refresh it.'
        : 'Search Console authentication expired. Reconnect Search Console to load indexing evidence.',
      action: 'reconnect',
      actionLabel: 'Reconnect Search Console',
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
        ? 'Showing the last available indexing evidence. Retry failed again. Wait a moment, or pause ad blockers and privacy extensions for this site.'
        : 'Retry failed again. Wait a moment, or pause ad blockers and privacy extensions for this site, then retry.',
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
