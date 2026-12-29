import type { PartnerLifecycleSite } from '../gscdump-api'
import { describe, expect, it } from 'vitest'
import {
  answerOf,
  classifySiteMove,
  leadNotice,
  projectSiteSourceHealth,
  projectSiteSourceSummary,
  projectSourceGate,
  siteCanonicalHostSettingsPath,
  viewOf,
} from './index'

const DAY = 86_400_000
const NOW = Date.parse('2026-12-29T12:00:00.000Z')
const BASE_SITE = {
  id: 'site_1',
  domain: 'example.com',
  url: 'https://example.com',
  gscdumpSiteId: 's_engine_1',
  syncStatus: 'synced',
}

function baseContext(overrides: Partial<Parameters<typeof projectSourceGate>[2]> = {}) {
  return {
    siteId: 'site_1',
    returnTo: '/pro/dashboard/sites/site_1/indexing',
    gscProperty: 'sc-domain:example.com',
    ...overrides,
  }
}

describe('source health state machine (viewOf / answerOf)', () => {
  it('keeps held data ready while surfacing notices in priority order', () => {
    const view = viewOf({
      readAt: NOW,
      regions: {
        access: { _tag: 'broken', fault: 'permission_lost' },
        data: {
          _tag: 'held',
          covers: { from: NOW - 90 * DAY, to: NOW - 2 * DAY },
          lastRowAt: NOW - 40 * DAY,
          freshUntil: NOW - DAY,
          complete: false,
        },
        work: { _tag: 'failed', cause: 'provider' },
      },
    }, NOW)

    expect(view._tag).toBe('ready')
    if (view._tag === 'ready') {
      expect(view.notices).toEqual(['broken', 'refresh_failed', 'stale', 'partial', 'quiet'])
      expect(leadNotice(view)).toBe('broken')
    }
  })

  it('distinguishes empty complete data from unstarted work and overdue waits', () => {
    const empty = viewOf({
      readAt: NOW,
      regions: {
        access: { _tag: 'linked' },
        data: { _tag: 'empty', askedAt: NOW - 3_600_000, freshUntil: NOW + DAY, complete: true },
        work: { _tag: 'idle' },
      },
    }, NOW)
    expect(empty).toMatchObject({ _tag: 'no_data', notices: [] })
    expect(answerOf(empty, 0, null, false)).toBe('none_in_period')

    const overdue = viewOf({
      readAt: NOW,
      regions: {
        access: { _tag: 'linked' },
        data: { _tag: 'none' },
        work: { _tag: 'moving', step: 'running', since: NOW - 2 * DAY, waitMs: DAY },
      },
    }, NOW)
    expect(overdue).toMatchObject({ _tag: 'sync_failed', region: 'work', cause: 'overdue' })

    const moving = viewOf({
      readAt: NOW,
      regions: {
        access: { _tag: 'linked' },
        data: { _tag: 'none' },
        work: { _tag: 'moving', step: 'running', since: NOW - 2 * 3_600_000, waitMs: DAY },
      },
    }, NOW)
    expect(moving).toMatchObject({ _tag: 'pending', step: 'running' })
  })

  it('reports not_covered when requested window starts before held coverage', () => {
    const view = viewOf({
      readAt: NOW,
      regions: {
        access: { _tag: 'linked' },
        data: {
          _tag: 'held',
          covers: { from: NOW - 7 * DAY, to: NOW - 2 * DAY },
          lastRowAt: NOW - 2 * DAY,
          freshUntil: NOW + 5 * DAY,
          complete: false,
        },
        work: { _tag: 'idle' },
      },
    }, NOW)

    expect(answerOf(view, 0, { from: NOW - 90 * DAY, to: NOW - 2 * DAY }, false)).toBe('not_covered')
    expect(answerOf(view, 0, { from: NOW - 7 * DAY, to: NOW - 2 * DAY }, true)).toBe('none_match')
  })
})

describe('projectSiteSourceHealth across all 6 Sources', () => {
  it('never confuses unlinked, refused, or awaiting-link Sites with healthy zero issues', () => {
    const unconnected = projectSiteSourceHealth({
      site: { ...BASE_SITE, gscdumpSiteId: null, syncStatus: null },
      gscAccountConnected: false,
      lifecycle: { settled: true, failed: false, readAt: NOW },
    }, NOW)

    for (const id of ['search-console', 'indexing', 'sitemaps'] as const) {
      expect(unconnected.sources[id].view).toMatchObject({ _tag: 'unconnected', gap: 'account_not_connected' })
      expect(unconnected.sources[id].needsAttention).toBe(true)
    }
    for (const id of ['bing', 'indexnow', 'google-indexing-api'] as const) {
      expect(unconnected.sources[id].view).toEqual({ _tag: 'unknown', why: 'not_read' })
      expect(unconnected.sources[id].needsAttention).toBe(false)
    }
    expect(projectSourceGate('search-console', unconnected, baseContext())).toMatchObject({
      _tag: 'Closed',
      screen: {
        action: {
          _tag: 'Link',
          label: 'Connect Google',
          to: expect.stringContaining('scope=read'),
        },
      },
    })

    const refused = projectSiteSourceHealth({
      site: { ...BASE_SITE, gscdumpSiteId: null, syncStatus: 'refused' },
      gscAccountConnected: true,
      lifecycle: { settled: true, failed: false, readAt: NOW },
    }, NOW)
    expect(refused.sources['search-console'].view).toEqual({ _tag: 'unconnected', gap: 'link_refused' })
    expect(projectSourceGate('search-console', refused, baseContext())).toMatchObject({
      _tag: 'Closed',
      screen: { kind: 'setup', title: 'Site not linked', action: { label: 'Manage Sites' } },
    })

    const awaiting = projectSiteSourceHealth({
      site: { ...BASE_SITE, gscdumpSiteId: null, syncStatus: null },
      gscAccountConnected: true,
      lifecycle: { settled: true, failed: false, readAt: NOW },
    }, NOW)
    expect(awaiting.sources.indexing.view).toEqual({ _tag: 'unconnected', gap: 'awaiting_link', via: 'search-console' })
  })

  it('distinguishes permission_lost from property_unverified and enforces COPY.md actions', () => {
    const permLost = projectSiteSourceHealth({
      site: BASE_SITE,
      gscAccountConnected: true,
      lifecycle: {
        settled: true,
        failed: false,
        readAt: NOW,
        permissionLost: true,
        accessLoss: 'permission_lost',
        hasData: true,
        oldestDate: '2026-09-01',
        newestDate: '2026-12-20',
      },
    }, NOW)
    const permGate = projectSourceGate('search-console', permLost, baseContext())
    expect(permGate).toMatchObject({
      _tag: 'Open',
      notice: {
        status: 'error',
        title: 'Search Console access lost',
        action: { _tag: 'Link', label: 'Reconnect Google' },
      },
    })

    const unverified = projectSiteSourceHealth({
      site: BASE_SITE,
      gscAccountConnected: true,
      lifecycle: {
        settled: true,
        failed: false,
        readAt: NOW,
        permissionLost: true,
        accessLoss: 'property_unverified',
        hasData: false,
      },
    }, NOW)
    const unverifiedGate = projectSourceGate('search-console', unverified, baseContext())
    expect(unverifiedGate).toMatchObject({
      _tag: 'Closed',
      screen: {
        kind: 'error',
        title: 'Search Console property not verified',
        action: { _tag: 'Link', label: 'Open Search Console', external: true },
      },
    })
  })

  it('projects Held Sites with neutral Held terminology and never as errors', () => {
    const held = projectSiteSourceHealth({
      site: BASE_SITE,
      gscAccountConnected: true,
      lifecycle: {
        settled: true,
        failed: false,
        readAt: NOW,
        hold: 'size_limit',
      },
    }, NOW)

    expect(held.sources['search-console'].view).toEqual({ _tag: 'paused', by: 'size_limit' })
    expect(held.sources.indexing.view).toEqual({ _tag: 'paused', by: 'size_limit' })
    expect(held.sources.sitemaps.view).toEqual({ _tag: 'paused', by: 'size_limit' })
    // Independent Sources do not inherit Search Console holds when unread.
    expect(held.sources.bing.view).toEqual({ _tag: 'unknown', why: 'not_read' })
    expect(held.sources.indexnow.view).toEqual({ _tag: 'unknown', why: 'not_read' })
    expect(held.sources['google-indexing-api'].view).toEqual({ _tag: 'unknown', why: 'not_read' })
    const gate = projectSourceGate('indexing', held, baseContext())
    expect(gate).toMatchObject({
      _tag: 'Closed',
      screen: {
        kind: 'neutral',
        title: 'This Site is held',
        label: 'Held',
      },
    })
  })

  it('keeps Bing, IndexNow, and Google Indexing API independent of Search Console access faults and holds', () => {
    const report = projectSiteSourceHealth({
      site: BASE_SITE,
      gscAccountConnected: true,
      lifecycle: {
        settled: true,
        failed: false,
        readAt: NOW,
        permissionLost: true,
        accessLoss: 'permission_lost',
      },
      bing: { enabled: true, status: 'loaded', stateTag: 'collecting', hasData: true, lastSuccessAt: '2026-12-28T00:00:00.000Z' },
      indexNow: { status: 'loaded', connectionTag: 'connected', hasReceipts: true, latestReceiptAt: '2026-12-28T00:00:00.000Z' },
      googleIndexingApi: { status: 'loaded', grantTag: 'active', hasReceipts: true },
    }, NOW)

    expect(report.sources['search-console'].view).toMatchObject({ _tag: 'sync_failed', region: 'access', cause: 'permission_lost' })
    expect(report.sources.indexing.view).toMatchObject({ _tag: 'sync_failed', region: 'access', cause: 'permission_lost' })
    expect(report.sources.bing.view).toMatchObject({ _tag: 'ready', notices: [] })
    expect(report.sources.indexnow.view).toMatchObject({ _tag: 'ready', notices: [] })
    expect(report.sources['google-indexing-api'].view).toMatchObject({ _tag: 'ready', data: 'live', notices: [] })

    // Malformed timestamps in wire dataStates degrade safely without epoch 0 coercion.
    const malformed = projectSiteSourceHealth({
      site: BASE_SITE,
      gscAccountConnected: true,
      lifecycle: {
        settled: true,
        failed: false,
        readAt: NOW,
        dataStates: {
          searchConsole: {
            access: { _tag: 'linked' },
            data: { _tag: 'none' },
            work: { _tag: 'moving', step: 'running', since: 'not-a-date', waitMs: DAY },
          },
          indexing: {
            access: { _tag: 'linked' },
            data: {
              _tag: 'held',
              covers: { from: 'not-a-date', to: '2026-12-28' },
              lastRowAt: '2026-12-28',
              freshUntil: '2027-01-20T00:00:00.000Z',
              complete: true,
            },
            work: { _tag: 'idle' },
          },
        },
      },
    }, NOW)
    expect(malformed.sources['search-console'].view).toEqual({ _tag: 'unknown', why: 'newer_server' })
    expect(malformed.sources.indexing.view).toMatchObject({ _tag: 'ready', covers: null })
  })

  it('prefers gscdump v9.5.0 dataStates over legacy fields and handles unknown newer-server tags', () => {
    const dataStates: NonNullable<PartnerLifecycleSite['dataStates']> = {
      searchConsole: {
        access: { _tag: 'linked' },
        data: {
          _tag: 'held',
          covers: { from: '2026-09-01', to: '2026-12-01' },
          lastRowAt: '2026-12-01',
          freshUntil: '2026-12-15T00:00:00.000Z',
          complete: true,
        },
        work: { _tag: 'idle' },
      },
      indexing: {
        access: { _tag: 'linked' },
        data: { _tag: 'empty', askedAt: '2026-12-28T00:00:00.000Z', freshUntil: '2027-01-20T00:00:00.000Z', complete: true },
        work: { _tag: 'idle' },
      },
      sitemaps: {
        access: { _tag: 'linked' },
        data: { _tag: 'none' },
        work: { _tag: 'failed', cause: 'site' },
      },
      bing: {
        access: { _tag: 'not_applicable', reason: 'not_enabled' },
        data: { _tag: 'none' },
        work: { _tag: 'idle' },
      },
      indexNow: {
        access: { _tag: 'broken', fault: 'key_rejected' },
        data: { _tag: 'held', covers: null, lastRowAt: '2026-12-10', freshUntil: null, complete: true },
        work: { _tag: 'idle' },
      },
    }

    const report = projectSiteSourceHealth({
      site: BASE_SITE,
      gscAccountConnected: true,
      lifecycle: {
        settled: true,
        failed: false,
        readAt: NOW,
        dataStates,
        // Legacy field says error, but dataStates wins.
        syncStatus: 'error',
      },
      googleIndexingApi: { status: 'loaded', grantTag: 'active' },
    }, NOW)

    expect(report.sources['search-console'].view).toMatchObject({ _tag: 'ready', notices: ['stale'] })
    expect(report.sources.indexing.view).toMatchObject({ _tag: 'no_data', notices: [] })
    expect(report.sources.sitemaps.view).toMatchObject({ _tag: 'sync_failed', region: 'work', cause: 'site' })
    expect(report.sources.bing.view).toEqual({ _tag: 'not_applicable', reason: 'not_enabled' })
    expect(report.sources.indexnow.view).toMatchObject({ _tag: 'ready', notices: ['broken'], access: { fault: 'key_rejected' } })
    expect(report.sources['google-indexing-api'].view).toMatchObject({ _tag: 'ready', data: 'live', notices: [] })

    // Summary excludes not_applicable Sources (Bing) and keeps all active ones.
    const summary = projectSiteSourceSummary(report, baseContext())
    expect(summary.map(item => item.id)).toEqual([
      'search-console',
      'indexing',
      'sitemaps',
      'indexnow',
      'google-indexing-api',
    ])

    // Newer server unknown tag without held data degrades to unknown: newer_server.
    const newer = projectSiteSourceHealth({
      site: BASE_SITE,
      gscAccountConnected: true,
      lifecycle: {
        settled: true,
        failed: false,
        readAt: NOW,
        dataStates: {
          searchConsole: {
            access: { _tag: 'unknown' },
            data: { _tag: 'none' },
            work: { _tag: 'idle' },
          },
        },
      },
    }, NOW)
    expect(newer.sources['search-console'].view).toEqual({ _tag: 'unknown', why: 'newer_server' })
  })

  it('projects Bing, IndexNow, and Google Indexing API fallback states cleanly', () => {
    const report = projectSiteSourceHealth({
      site: BASE_SITE,
      gscAccountConnected: true,
      lifecycle: {
        settled: true,
        failed: false,
        readAt: NOW,
        hasData: true,
        isComplete: true,
        oldestDate: '2026-09-01',
        newestDate: '2026-12-28',
        sitemapStatus: 'ready',
        indexingStatus: 'ready',
        indexingCompleted: 25,
        indexingTotal: 25,
      },
      bing: { enabled: true, status: 'loaded', stateTag: 'linkable', reason: 'permission-lost' },
      indexNow: { status: 'loaded', connectionTag: 'verification-required', hasReceipts: true, latestReceiptAt: '2026-12-20T00:00:00.000Z' },
      googleIndexingApi: { status: 'loaded', grantTag: 'rejected', hasReceipts: false },
    }, NOW)

    expect(report.sources.bing.view).toMatchObject({ _tag: 'sync_failed', region: 'access', cause: 'relink_required' })
    expect(report.sources.indexnow.view).toMatchObject({ _tag: 'ready', notices: ['broken'], access: { fault: 'key_rejected' } })
    expect(report.sources['google-indexing-api'].view).toMatchObject({ _tag: 'sync_failed', region: 'access', cause: 'reauth_required' })

    expect(projectSourceGate('bing', report, baseContext())).toMatchObject({
      _tag: 'Closed',
      screen: {
        kind: 'error',
        title: 'Bing needs a new link',
        action: { _tag: 'Link', label: 'Open Bing' },
      },
    })

    const quotaReport = projectSiteSourceHealth({
      site: BASE_SITE,
      gscAccountConnected: true,
      lifecycle: {
        settled: true,
        failed: false,
        readAt: NOW,
        indexingStatus: 'quota_reached',
      },
    }, NOW)
    const quotaGate = projectSourceGate('indexing', quotaReport, baseContext())
    expect(quotaGate).toMatchObject({
      _tag: 'Closed',
      screen: {
        kind: 'neutral',
        title: 'URL Inspection limit reached',
      },
    })
    if (quotaGate._tag === 'Closed') {
      expect(quotaGate.screen.line).not.toContain('Free allowance')
    }
  })
})

describe('site_moved classification and Source Health integration', () => {
  it('classifies active host switches ahead of canonical redirects and domain moves', () => {
    expect(classifySiteMove({
      activeHostSwitch: { fromHost: 'example.com', toHost: 'www.example.com', state: 'pending_collection' },
      siteMove: { _tag: 'CanonicalRedirect', from: 'example.com', to: 'www.example.com', status: 301 },
    })).toEqual({
      _tag: 'host_switch_active',
      from: 'example.com',
      to: 'www.example.com',
      state: 'pending_collection',
    })

    expect(classifySiteMove({
      siteMove: { _tag: 'CanonicalRedirect', from: 'example.com', to: 'www.example.com', status: 308 },
    })).toEqual({
      _tag: 'canonical_redirect',
      from: 'example.com',
      to: 'www.example.com',
      status: 308,
    })

    expect(classifySiteMove({
      siteMove: { _tag: 'DomainMoved', from: 'old.example', to: 'new.example', status: 301 },
    })).toEqual({
      _tag: 'domain_moved',
      from: 'old.example',
      to: 'new.example',
      status: 301,
    })

    expect(classifySiteMove({
      crossHostSitemaps: { siteHost: 'example.com', targetHost: 'www.example.com' },
    })).toEqual({
      _tag: 'cross_host_sitemaps',
      from: 'example.com',
      to: 'www.example.com',
    })
  })

  it('surfaces canonical redirect notice with direct link to Site settings without hiding held data', () => {
    const report = projectSiteSourceHealth({
      site: BASE_SITE,
      gscAccountConnected: true,
      lifecycle: {
        settled: true,
        failed: false,
        readAt: NOW,
        hasData: true,
        isComplete: true,
        oldestDate: '2026-09-01',
        newestDate: '2026-12-28',
        indexingStatus: 'ready',
        indexingCompleted: 10,
        indexingTotal: 10,
      },
      siteMove: classifySiteMove({
        siteMove: { _tag: 'CanonicalRedirect', from: 'example.com', to: 'www.example.com', status: 301 },
      }),
    }, NOW)

    expect(report.sources.indexing.view).toMatchObject({ _tag: 'ready', notices: ['site_moved'] })
    const gate = projectSourceGate('indexing', report, baseContext())
    expect(gate).toMatchObject({
      _tag: 'Open',
      notice: {
        status: 'warning',
        title: 'example.com redirects to www.example.com',
        action: {
          _tag: 'Link',
          label: 'Switch to www.example.com',
          to: siteCanonicalHostSettingsPath('site_1'),
        },
      },
    })
  })

  it('surfaces active host switch as neutral progress instead of overdue failure', () => {
    const report = projectSiteSourceHealth({
      site: BASE_SITE,
      gscAccountConnected: true,
      lifecycle: {
        settled: true,
        failed: false,
        readAt: NOW,
        hasData: true,
        isComplete: true,
        oldestDate: '2026-09-01',
        newestDate: '2026-12-28',
      },
      siteMove: {
        _tag: 'host_switch_active',
        from: 'example.com',
        to: 'www.example.com',
        state: 'pending_collection',
      },
    }, NOW)

    expect(report.sources['search-console'].view).toMatchObject({ _tag: 'ready', notices: ['refreshing'] })
    expect(projectSourceGate('search-console', report, baseContext())).toMatchObject({
      _tag: 'Open',
      notice: {
        status: 'neutral',
        title: 'Switching canonical host to www.example.com',
      },
    })
  })
})
