import { GscdumpV1Error } from '@gscdump/sdk/v1'
import { describe, expect, it } from 'vitest'
import { resolveIndexingOverviewError } from './indexing-overview-error'

describe('resolveIndexingOverviewError', () => {
  it('explains ad blocker and connection causes on an online network failure', () => {
    const error = new GscdumpV1Error({
      code: 'network_error',
      message: 'partner.sites.indexing.diagnostics.get: network request failed',
      retryable: true,
      details: { attempts: 3 },
      cause: new TypeError('Failed to fetch'),
    })

    const initial = resolveIndexingOverviewError({
      kind: 'diagnosis',
      error,
      hasSnapshot: false,
      online: true,
      retryAttempts: 0,
    })
    expect(initial).toEqual({
      title: 'Indexing diagnosis failed to load',
      description: 'Could not reach Request Indexing. Check your connection, or pause ad blockers and privacy extensions for this site, then retry.',
      action: 'retry',
      actionLabel: 'Retry loading',
    })

    const afterRetry = resolveIndexingOverviewError({
      kind: 'diagnosis',
      error,
      hasSnapshot: false,
      online: true,
      retryAttempts: 1,
    })
    expect(afterRetry.description).toContain('AdGuard')
    expect(afterRetry.description).toContain('retry could not reach Request Indexing')
  })

  it('reports offline state separately from extension blocking', () => {
    const view = resolveIndexingOverviewError({
      kind: 'sitemap',
      error: new TypeError('Failed to fetch'),
      hasSnapshot: false,
      online: false,
      retryAttempts: 0,
    })
    expect(view).toEqual({
      title: 'Sitemap evidence failed to load',
      description: 'You are offline. Reconnect to the internet, then retry.',
      action: 'retry',
      actionLabel: 'Retry loading',
    })
  })

  it('offers Reconnect Search Console instead of a dead Retry on expired auth', () => {
    const error = new GscdumpV1Error({
      code: 'unauthorized',
      message: 'Unauthorized',
      status: 401,
      retryable: false,
      details: {},
    })
    const view = resolveIndexingOverviewError({
      kind: 'diagnosis',
      error,
      hasSnapshot: false,
      online: true,
      retryAttempts: 0,
    })
    expect(view.action).toBe('reconnect')
    expect(view.actionLabel).toBe('Reconnect Search Console')
  })

  it('keeps Refresh status for sitemap-collection failures', () => {
    const view = resolveIndexingOverviewError({
      kind: 'sitemap-collection',
      error: null,
      hasSnapshot: false,
      online: true,
      retryAttempts: 0,
    })
    expect(view).toEqual({
      title: 'Latest sitemap collection failed',
      description: 'Sitemap collection failed. Refresh status to check for changes.',
      action: 'refresh',
      actionLabel: 'Refresh status',
    })
  })

  it('escalates guidance after a failed retry on server errors', () => {
    const view = resolveIndexingOverviewError({
      kind: 'diagnosis',
      error: { statusCode: 500, message: 'Internal error' },
      hasSnapshot: false,
      online: true,
      retryAttempts: 1,
    })
    expect(view.description).toContain('Retry failed again')
    expect(view.description).toContain('ad blockers')
  })
})
