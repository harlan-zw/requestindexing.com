import type { SiteHoldReason } from '@gscdump/contracts'
import type { PartnerLifecycleAccount, PartnerLifecycleSite } from '../gscdump-api'
import type { SiteAccessLoss } from '../site-access'
import type { SiteMoveState } from './site-move'
import type {
  RequestIndexingSourceId,
  SourceAccess,
  SourceData,
  SourceFacts,
  SourceRead,
  SourceRegions,
  SourceView,
  SourceWork,
} from './state'
import { isSiteMovedWarning } from './site-move'
import { leadNotice, REQUEST_INDEXING_SOURCES, viewOfRead } from './state'

const HOUR = 3_600_000
const DAY = 24 * HOUR

const FRESH_FOR_MS = {
  'search-console': 10 * DAY,
  'indexing': 30 * DAY,
  'sitemaps': 30 * DAY,
  'bing': 7 * DAY,
} as const

const WAIT_MS = {
  'search-console': DAY,
  'indexing': 7 * DAY,
  'sitemaps': 3 * DAY,
  'bing': 3 * DAY,
  'indexnow': 3 * DAY,
} as const

type GscdumpDataStateClient = NonNullable<NonNullable<PartnerLifecycleSite['dataStates']>['searchConsole']>

export interface SiteHealthLifecycleInput {
  readonly settled: boolean
  readonly failed: boolean
  readonly readAt: number
  readonly accountStatus?: PartnerLifecycleAccount['status'] | null
  readonly dataStates?: PartnerLifecycleSite['dataStates'] | null
  readonly hold?: SiteHoldReason | null
  readonly syncStatus?: 'pending' | 'syncing' | 'synced' | 'error' | 'idle' | null
  readonly permissionLost?: boolean
  readonly accessLoss?: SiteAccessLoss | null
  readonly gscPropertyUrl?: string | null
  readonly oldestDate?: string | null
  readonly newestDate?: string | null
  readonly daysSynced?: number
  readonly hasData?: boolean
  readonly isComplete?: boolean
  readonly isSyncing?: boolean
  readonly lastSyncAt?: number | null
  readonly updatedAt?: string | null
  readonly sitemapStatus?: string | null
  readonly indexingStatus?: string | null
  readonly indexingCompleted?: number
  readonly indexingTotal?: number
}

export interface SiteHealthIndexNowInput {
  readonly status: 'idle' | 'loading' | 'loaded' | 'error'
  readonly connectionTag?: 'disconnected' | 'verification-required' | 'connected' | null
  readonly verifiedAt?: string | null
  readonly keyLocation?: string | null
  readonly automaticSendingOn?: boolean
  readonly automaticSendingSince?: string | null
  readonly hasLastAutomaticCheck?: boolean
  readonly hasReceipts?: boolean
  readonly latestReceiptTag?: 'accepted' | 'failed' | 'rejected' | 'retrying' | 'pending' | null
  readonly latestReceiptAt?: string | null
}

export interface SiteHealthBingInput {
  readonly enabled: boolean
  readonly status?: 'idle' | 'loading' | 'loaded' | 'error'
  readonly stateTag?: 'collecting' | 'linkable' | 'verification-required' | 'grant-required' | 'reauthorization-required' | 'unavailable' | null
  readonly reason?: string | null
  readonly hasData?: boolean
  readonly lastSuccessAt?: string | null
}

export interface SiteHealthGoogleIndexingApiInput {
  readonly status: 'idle' | 'loading' | 'loaded' | 'error'
  readonly grantTag?: 'active' | 'missing' | 'rejected' | 'unavailable' | null
  readonly hasReceipts?: boolean
}

export interface ProjectSiteSourceHealthInput {
  readonly site: {
    readonly id: string
    readonly domain?: string | null
    readonly url?: string | null
    readonly gscdumpSiteId?: string | null
    readonly syncStatus?: string | null
  } | null
  readonly gscAccountConnected: boolean
  readonly gscAccountStatus?: PartnerLifecycleAccount['status'] | null
  readonly lifecycle: SiteHealthLifecycleInput
  readonly siteMove?: SiteMoveState | null
  readonly indexNow?: SiteHealthIndexNowInput | null
  readonly bing?: SiteHealthBingInput | null
  readonly googleIndexingApi?: SiteHealthGoogleIndexingApiInput | null
}

export interface ProjectedSourceHealth {
  readonly id: RequestIndexingSourceId
  readonly read: SourceRead
  readonly view: SourceView
  /** True when the Source has a blocking state or an active user-facing notice. */
  readonly needsAttention: boolean
}

export interface SiteSourceHealthReport {
  readonly sources: Readonly<Record<RequestIndexingSourceId, ProjectedSourceHealth>>
  readonly order: readonly RequestIndexingSourceId[]
  readonly attention: readonly RequestIndexingSourceId[]
  readonly siteMove: SiteMoveState
}

function parseIsoMs(value: string | null | undefined): number | null {
  if (!value)
    return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

function parseDayStartMs(value: string | null | undefined): number | null {
  if (!value)
    return null
  const normalized = value.length === 10 ? `${value}T00:00:00.000Z` : value
  return parseIsoMs(normalized)
}

/**
 * Normalize a gscdump v9.5.0 `SiteDataStateClient` wire object into our pure
 * `{ access, data, work }` regions. Unknown tags from newer servers are
 * preserved safely as unknown markers without hiding held data.
 */
function fromGscdumpDataState(state: GscdumpDataStateClient): SourceRegions {
  const access: SourceAccess = (() => {
    switch (state.access._tag) {
      case 'linked':
        return { _tag: 'linked' }
      case 'not_applicable':
        return { _tag: 'not_applicable', reason: state.access.reason }
      case 'unlinked':
        return { _tag: 'unlinked', gap: state.access.gap }
      case 'broken':
        return { _tag: 'broken', fault: state.access.fault }
      default:
        return { _tag: 'unknown' } as unknown as SourceAccess
    }
  })()

  const data: SourceData = (() => {
    switch (state.data._tag) {
      case 'none':
        return { _tag: 'none' }
      case 'live':
        return { _tag: 'live' }
      case 'empty':
        return {
          _tag: 'empty',
          askedAt: parseIsoMs(state.data.askedAt),
          freshUntil: parseIsoMs(state.data.freshUntil),
          complete: state.data.complete,
        }
      case 'held':
        return {
          _tag: 'held',
          covers: state.data.covers
            ? {
                from: parseDayStartMs(state.data.covers.from) ?? 0,
                to: parseDayStartMs(state.data.covers.to) ?? 0,
              }
            : null,
          lastRowAt: parseDayStartMs(state.data.lastRowAt),
          freshUntil: parseIsoMs(state.data.freshUntil),
          complete: state.data.complete,
        }
      default:
        return { _tag: 'unknown' } as unknown as SourceData
    }
  })()

  const work: SourceWork = (() => {
    switch (state.work._tag) {
      case 'idle':
        return { _tag: 'idle' }
      case 'moving':
        return {
          _tag: 'moving',
          step: state.work.step,
          since: parseIsoMs(state.work.since) ?? 0,
          waitMs: state.work.waitMs,
        }
      case 'paused':
        return { _tag: 'paused', by: state.work.by }
      case 'failed':
        return { _tag: 'failed', cause: state.work.cause }
      default:
        return { _tag: 'unknown' } as unknown as SourceWork
    }
  })()

  return { access, data, work }
}

function readOf(regions: SourceRegions, readAt: number): SourceRead {
  return { _tag: 'read', facts: { regions, readAt } }
}

function accountFault(status: PartnerLifecycleAccount['status'] | null | undefined): string | null {
  if (status === 'reauth_required' || status === 'refresh_missing')
    return 'reauth_required'
  if (status === 'scope_missing')
    return 'scope_missing'
  return null
}

function applySiteMoveOverlay(regions: SourceRegions, siteMove: SiteMoveState, readAt: number): SourceRegions {
  if (siteMove._tag === 'host_switch_active') {
    return {
      ...regions,
      work: regions.work._tag === 'idle'
        ? { _tag: 'moving', step: 'preparing', since: readAt, waitMs: DAY }
        : regions.work,
    }
  }
  if (!isSiteMovedWarning(siteMove))
    return regions
  // Never overwrite an account/permission fault with a move hint; access loss
  // stops collection first.
  if (regions.access._tag !== 'linked')
    return regions
  const fault = siteMove._tag === 'domain_moved' ? 'site_moved' : 'host_mismatch'
  return {
    ...regions,
    access: { _tag: 'broken', fault },
  }
}

function projectSearchConsole(input: ProjectSiteSourceHealthInput): SourceRead {
  const { site, gscAccountConnected, lifecycle } = input
  const siteMove = input.siteMove ?? { _tag: 'none' }
  const accountStatus = lifecycle.accountStatus ?? input.gscAccountStatus ?? null

  if (!site)
    return { _tag: 'not_read' }

  if (!site.gscdumpSiteId) {
    if (site.syncStatus === 'refused') {
      return readOf({
        access: { _tag: 'unlinked', gap: 'link_refused' },
        data: { _tag: 'none' },
        work: { _tag: 'idle' },
      }, lifecycle.readAt)
    }
    const acctFault = accountFault(accountStatus)
    if (acctFault) {
      return readOf({
        access: { _tag: 'broken', fault: acctFault },
        data: { _tag: 'none' },
        work: { _tag: 'idle' },
      }, lifecycle.readAt)
    }
    return readOf({
      access: { _tag: 'unlinked', gap: gscAccountConnected ? 'awaiting_link' : 'account_not_connected' },
      data: { _tag: 'none' },
      work: { _tag: 'idle' },
    }, lifecycle.readAt)
  }

  if (lifecycle.failed)
    return { _tag: 'read_failed', lastKnown: null }

  if (!lifecycle.settled)
    return { _tag: 'not_read' }

  // Prefer gscdump v9.5.0 dataStates when present.
  const wire = lifecycle.dataStates?.searchConsole
  if (wire) {
    const base = fromGscdumpDataState(wire)
    return readOf(applySiteMoveOverlay(base, siteMove, lifecycle.readAt), lifecycle.readAt)
  }

  // Fallback projection from authoritative lifecycle fields.
  const acctFault = accountFault(accountStatus)
  const access: SourceAccess = lifecycle.accessLoss === 'property_unverified'
    ? { _tag: 'broken', fault: 'property_unverified' }
    : lifecycle.accessLoss === 'permission_lost' || lifecycle.permissionLost
      ? { _tag: 'broken', fault: 'permission_lost' }
      : acctFault
        ? { _tag: 'broken', fault: acctFault }
        : { _tag: 'linked' }

  const oldestMs = parseDayStartMs(lifecycle.oldestDate)
  const newestMs = parseDayStartMs(lifecycle.newestDate)
  const covers = oldestMs !== null && newestMs !== null ? { from: oldestMs, to: newestMs } : null
  const freshUntil = newestMs !== null
    ? newestMs + FRESH_FOR_MS['search-console']
    : lifecycle.lastSyncAt
      ? lifecycle.lastSyncAt + FRESH_FOR_MS['search-console']
      : null

  let data: SourceData
  if (lifecycle.hasData || covers !== null || (lifecycle.daysSynced ?? 0) > 0) {
    data = {
      _tag: 'held',
      covers,
      lastRowAt: newestMs,
      freshUntil,
      complete: Boolean(lifecycle.isComplete),
    }
  }
  else if (lifecycle.syncStatus === 'synced' && lifecycle.isComplete) {
    data = {
      _tag: 'empty',
      askedAt: lifecycle.lastSyncAt ?? parseIsoMs(lifecycle.updatedAt),
      freshUntil,
      complete: true,
    }
  }
  else {
    data = { _tag: 'none' }
  }

  let work: SourceWork
  if (lifecycle.hold) {
    work = { _tag: 'paused', by: lifecycle.hold }
  }
  else if (lifecycle.syncStatus === 'error') {
    work = { _tag: 'failed', cause: 'provider' }
  }
  else if (lifecycle.syncStatus === 'syncing' || lifecycle.syncStatus === 'pending' || lifecycle.isSyncing) {
    const since = parseIsoMs(lifecycle.updatedAt) ?? lifecycle.lastSyncAt ?? lifecycle.readAt
    work = {
      _tag: 'moving',
      step: lifecycle.syncStatus === 'pending' ? 'queued' : 'running',
      since,
      waitMs: WAIT_MS['search-console'],
    }
  }
  else {
    work = { _tag: 'idle' }
  }

  return readOf(applySiteMoveOverlay({ access, data, work }, siteMove, lifecycle.readAt), lifecycle.readAt)
}

function parentDependencyBlock(searchConsoleView: SourceView): SourceAccess | null {
  if (searchConsoleView._tag === 'unconnected')
    return { _tag: 'unlinked', gap: searchConsoleView.gap, via: 'search-console' }
  if (searchConsoleView._tag === 'sync_failed' && searchConsoleView.region === 'access')
    return { _tag: 'broken', fault: searchConsoleView.cause, via: 'search-console' }
  if (searchConsoleView._tag === 'ready' && searchConsoleView.access._tag === 'broken')
    return { _tag: 'broken', fault: searchConsoleView.access.fault, via: 'search-console' }
  return null
}

function parentHoldPause(searchConsoleView: SourceView): SourceWork | null {
  if (searchConsoleView._tag === 'paused')
    return { _tag: 'paused', by: searchConsoleView.by }
  return null
}

function inheritParentAccess(regions: SourceRegions, parentView: SourceView): SourceRegions {
  const parentAccess = parentDependencyBlock(parentView)
  if (parentAccess && regions.access._tag === 'linked') {
    return { ...regions, access: parentAccess }
  }
  return regions
}

function projectIndexing(input: ProjectSiteSourceHealthInput, searchConsoleView: SourceView): SourceRead {
  const { site, lifecycle } = input
  const siteMove = input.siteMove ?? { _tag: 'none' }
  if (!site)
    return { _tag: 'not_read' }

  if (!site.gscdumpSiteId) {
    const dep = parentDependencyBlock(searchConsoleView)
    return dep
      ? readOf({ access: dep, data: { _tag: 'none' }, work: { _tag: 'idle' } }, lifecycle.readAt)
      : { _tag: 'not_read' }
  }

  if (lifecycle.failed)
    return { _tag: 'read_failed', lastKnown: null }
  if (!lifecycle.settled)
    return { _tag: 'not_read' }

  const holdPause = parentHoldPause(searchConsoleView)
  if (holdPause) {
    return readOf({ access: { _tag: 'linked' }, data: { _tag: 'none' }, work: holdPause }, lifecycle.readAt)
  }

  const wire = lifecycle.dataStates?.indexing
  if (wire) {
    const regions = inheritParentAccess(applySiteMoveOverlay(fromGscdumpDataState(wire), siteMove, lifecycle.readAt), searchConsoleView)
    return readOf(regions, lifecycle.readAt)
  }

  const parentAccess = parentDependencyBlock(searchConsoleView)
  const access: SourceAccess = parentAccess ?? { _tag: 'linked' }
  const completed = lifecycle.indexingCompleted ?? 0
  const total = lifecycle.indexingTotal ?? 0
  const status = lifecycle.indexingStatus ?? null
  const updatedMs = parseIsoMs(lifecycle.updatedAt) ?? lifecycle.lastSyncAt ?? lifecycle.readAt

  let data: SourceData
  if (completed > 0) {
    data = {
      _tag: 'held',
      covers: null,
      lastRowAt: updatedMs,
      freshUntil: updatedMs + FRESH_FOR_MS.indexing,
      complete: status === 'ready' && (total === 0 || completed >= total),
    }
  }
  else if (status === 'no_urls' || status === 'ready') {
    data = {
      _tag: 'empty',
      askedAt: updatedMs,
      freshUntil: updatedMs + FRESH_FOR_MS.indexing,
      complete: true,
    }
  }
  else {
    data = { _tag: 'none' }
  }

  let work: SourceWork
  if (status === 'failed') {
    work = { _tag: 'failed', cause: 'provider' }
  }
  else if (status === 'quota_reached') {
    work = { _tag: 'failed', cause: 'quota' }
  }
  else if (status === 'waiting_for_sitemaps' || status === 'discovering' || status === 'checking') {
    work = {
      _tag: 'moving',
      step: status === 'waiting_for_sitemaps' ? 'queued' : 'running',
      since: updatedMs,
      waitMs: WAIT_MS.indexing,
    }
  }
  else if (status === 'disabled') {
    return readOf({
      access: { _tag: 'unlinked', gap: 'inspection_off' },
      data,
      work: { _tag: 'idle' },
    }, lifecycle.readAt)
  }
  else {
    work = { _tag: 'idle' }
  }

  return readOf(applySiteMoveOverlay({ access, data, work }, siteMove, lifecycle.readAt), lifecycle.readAt)
}

function projectSitemaps(input: ProjectSiteSourceHealthInput, searchConsoleView: SourceView): SourceRead {
  const { site, lifecycle } = input
  const siteMove = input.siteMove ?? { _tag: 'none' }
  if (!site)
    return { _tag: 'not_read' }

  if (!site.gscdumpSiteId) {
    const dep = parentDependencyBlock(searchConsoleView)
    return dep
      ? readOf({ access: dep, data: { _tag: 'none' }, work: { _tag: 'idle' } }, lifecycle.readAt)
      : { _tag: 'not_read' }
  }

  if (lifecycle.failed)
    return { _tag: 'read_failed', lastKnown: null }
  if (!lifecycle.settled)
    return { _tag: 'not_read' }

  const holdPause = parentHoldPause(searchConsoleView)
  if (holdPause) {
    return readOf({ access: { _tag: 'linked' }, data: { _tag: 'none' }, work: holdPause }, lifecycle.readAt)
  }

  const wire = lifecycle.dataStates?.sitemaps
  if (wire) {
    const regions = inheritParentAccess(applySiteMoveOverlay(fromGscdumpDataState(wire), siteMove, lifecycle.readAt), searchConsoleView)
    return readOf(regions, lifecycle.readAt)
  }

  const parentAccess = parentDependencyBlock(searchConsoleView)
  const access: SourceAccess = parentAccess ?? { _tag: 'linked' }
  const status = lifecycle.sitemapStatus ?? null
  const updatedMs = parseIsoMs(lifecycle.updatedAt) ?? lifecycle.lastSyncAt ?? lifecycle.readAt

  let data: SourceData
  if (status === 'ready' || status === 'auto_submitted') {
    data = {
      _tag: 'held',
      covers: null,
      lastRowAt: updatedMs,
      freshUntil: updatedMs + FRESH_FOR_MS.sitemaps,
      complete: true,
    }
  }
  else if (status === 'none_found') {
    data = {
      _tag: 'empty',
      askedAt: updatedMs,
      freshUntil: updatedMs + FRESH_FOR_MS.sitemaps,
      complete: true,
    }
  }
  else {
    data = { _tag: 'none' }
  }

  let work: SourceWork
  if (status === 'failed') {
    work = { _tag: 'failed', cause: 'provider' }
  }
  else if (status === 'discovering' || status === 'syncing' || status === 'unknown') {
    work = {
      _tag: 'moving',
      step: status === 'unknown' ? 'queued' : 'running',
      since: updatedMs,
      waitMs: WAIT_MS.sitemaps,
    }
  }
  else {
    work = { _tag: 'idle' }
  }

  return readOf(applySiteMoveOverlay({ access, data, work }, siteMove, lifecycle.readAt), lifecycle.readAt)
}

function projectBing(input: ProjectSiteSourceHealthInput, searchConsoleView: SourceView): SourceRead {
  const { site, lifecycle, bing } = input
  if (!site)
    return { _tag: 'not_read' }

  if (bing && !bing.enabled) {
    return readOf({
      access: { _tag: 'not_applicable', reason: 'not_enabled' },
      data: { _tag: 'none' },
      work: { _tag: 'idle' },
    }, lifecycle.readAt)
  }

  if (!site.gscdumpSiteId) {
    const dep = parentDependencyBlock(searchConsoleView)
    return dep
      ? readOf({ access: dep, data: { _tag: 'none' }, work: { _tag: 'idle' } }, lifecycle.readAt)
      : { _tag: 'not_read' }
  }

  if (lifecycle.failed && (!bing || bing.status === 'error'))
    return { _tag: 'read_failed', lastKnown: null }

  const holdPause = parentHoldPause(searchConsoleView)
  if (holdPause)
    return readOf({ access: { _tag: 'linked' }, data: { _tag: 'none' }, work: holdPause }, lifecycle.readAt)

  const wire = lifecycle.dataStates?.bing
  if (wire) {
    return readOf(inheritParentAccess(fromGscdumpDataState(wire), searchConsoleView), lifecycle.readAt)
  }

  const parentAccess = parentDependencyBlock(searchConsoleView)
  if (!bing || bing.status === 'idle' || bing.status === 'loading') {
    return parentAccess
      ? readOf({ access: parentAccess, data: { _tag: 'none' }, work: { _tag: 'idle' } }, lifecycle.readAt)
      : { _tag: 'not_read' }
  }
  if (bing.status === 'error')
    return { _tag: 'read_failed', lastKnown: null }

  switch (bing.stateTag) {
    case 'unavailable':
      return readOf({
        access: { _tag: 'not_applicable', reason: bing.reason ?? 'not_enabled' },
        data: { _tag: 'none' },
        work: { _tag: 'idle' },
      }, lifecycle.readAt)
    case 'grant-required':
      return readOf({
        access: parentAccess ?? { _tag: 'unlinked', gap: 'account_not_connected' },
        data: { _tag: 'none' },
        work: { _tag: 'idle' },
      }, lifecycle.readAt)
    case 'verification-required':
      return readOf({
        access: parentAccess ?? { _tag: 'unlinked', gap: 'not_verified' },
        data: { _tag: 'none' },
        work: { _tag: 'idle' },
      }, lifecycle.readAt)
    case 'linkable':
      if (bing.reason === 'permission-lost' || bing.reason === 'binding-stalled') {
        return readOf({
          access: { _tag: 'broken', fault: 'relink_required' },
          data: { _tag: 'none' },
          work: { _tag: 'idle' },
        }, lifecycle.readAt)
      }
      return readOf({
        access: parentAccess ?? { _tag: 'unlinked', gap: 'not_linked' },
        data: { _tag: 'none' },
        work: { _tag: 'idle' },
      }, lifecycle.readAt)
    case 'reauthorization-required':
      return readOf({
        access: { _tag: 'broken', fault: 'reauth_required' },
        data: { _tag: 'none' },
        work: { _tag: 'idle' },
      }, lifecycle.readAt)
    case 'collecting': {
      const lastSuccessMs = parseIsoMs(bing.lastSuccessAt)
      const freshUntil = lastSuccessMs ? lastSuccessMs + FRESH_FOR_MS.bing : null
      const data: SourceData = bing.hasData
        ? { _tag: 'held', covers: null, lastRowAt: lastSuccessMs, freshUntil, complete: true }
        : { _tag: 'empty', askedAt: lastSuccessMs, freshUntil, complete: Boolean(lastSuccessMs) }
      const work: SourceWork = lastSuccessMs
        ? { _tag: 'idle' }
        : { _tag: 'moving', step: 'queued', since: lifecycle.readAt, waitMs: WAIT_MS.bing }
      return readOf(inheritParentAccess({ access: { _tag: 'linked' }, data, work }, searchConsoleView), lifecycle.readAt)
    }
    default:
      return { _tag: 'not_read' }
  }
}

function projectIndexNow(input: ProjectSiteSourceHealthInput, searchConsoleView: SourceView): SourceRead {
  const { site, lifecycle, indexNow } = input
  const siteMove = input.siteMove ?? { _tag: 'none' }
  if (!site)
    return { _tag: 'not_read' }

  if (!site.gscdumpSiteId) {
    const dep = parentDependencyBlock(searchConsoleView)
    return dep
      ? readOf({ access: dep, data: { _tag: 'none' }, work: { _tag: 'idle' } }, lifecycle.readAt)
      : { _tag: 'not_read' }
  }

  const holdPause = parentHoldPause(searchConsoleView)
  if (holdPause)
    return readOf({ access: { _tag: 'linked' }, data: { _tag: 'none' }, work: holdPause }, lifecycle.readAt)

  const wire = lifecycle.dataStates?.indexNow
  if (wire) {
    return readOf(inheritParentAccess(applySiteMoveOverlay(fromGscdumpDataState(wire), siteMove, lifecycle.readAt), searchConsoleView), lifecycle.readAt)
  }

  const parentAccess = parentDependencyBlock(searchConsoleView)
  if (!indexNow || indexNow.status === 'idle' || indexNow.status === 'loading') {
    if (lifecycle.failed)
      return { _tag: 'read_failed', lastKnown: null }
    return parentAccess
      ? readOf({ access: parentAccess, data: { _tag: 'none' }, work: { _tag: 'idle' } }, lifecycle.readAt)
      : { _tag: 'not_read' }
  }

  if (indexNow.status === 'error')
    return { _tag: 'read_failed', lastKnown: null }

  const latestAt = parseIsoMs(indexNow.latestReceiptAt)
  const verifiedAt = parseIsoMs(indexNow.verifiedAt)

  if (indexNow.connectionTag === 'disconnected') {
    return readOf({
      access: parentAccess ?? { _tag: 'unlinked', gap: 'no_key' },
      data: { _tag: 'none' },
      work: { _tag: 'idle' },
    }, lifecycle.readAt)
  }

  if (indexNow.connectionTag === 'verification-required') {
    // Previous receipts prove the key worked before and the key file is now gone.
    if (indexNow.hasReceipts) {
      return readOf({
        access: { _tag: 'broken', fault: 'key_rejected' },
        data: { _tag: 'held', covers: null, lastRowAt: latestAt, freshUntil: null, complete: true },
        work: { _tag: 'idle' },
      }, lifecycle.readAt)
    }
    return readOf({
      access: parentAccess ?? { _tag: 'unlinked', gap: 'key_not_verified' },
      data: { _tag: 'none' },
      work: { _tag: 'idle' },
    }, lifecycle.readAt)
  }

  if (indexNow.connectionTag === 'connected') {
    const autoSince = parseIsoMs(indexNow.automaticSendingSince)
    if (!indexNow.hasReceipts && !indexNow.hasLastAutomaticCheck && indexNow.automaticSendingOn && autoSince !== null) {
      return readOf(inheritParentAccess(applySiteMoveOverlay({
        access: { _tag: 'linked' },
        data: { _tag: 'none' },
        work: { _tag: 'moving', step: 'queued', since: autoSince, waitMs: WAIT_MS.indexnow },
      }, siteMove, lifecycle.readAt), searchConsoleView), lifecycle.readAt)
    }

    const work: SourceWork = indexNow.latestReceiptTag === 'failed' || indexNow.latestReceiptTag === 'rejected'
      ? { _tag: 'failed', cause: 'provider' }
      : indexNow.latestReceiptTag === 'retrying' || indexNow.latestReceiptTag === 'pending'
        ? { _tag: 'moving', step: 'running', since: latestAt ?? lifecycle.readAt, waitMs: WAIT_MS.indexnow }
        : { _tag: 'idle' }

    const data: SourceData = indexNow.hasReceipts
      ? { _tag: 'held', covers: null, lastRowAt: latestAt, freshUntil: null, complete: true }
      : { _tag: 'empty', askedAt: verifiedAt, freshUntil: null, complete: true }

    return readOf(inheritParentAccess(applySiteMoveOverlay({ access: { _tag: 'linked' }, data, work }, siteMove, lifecycle.readAt), searchConsoleView), lifecycle.readAt)
  }

  return { _tag: 'not_read' }
}

function projectGoogleIndexingApi(input: ProjectSiteSourceHealthInput, searchConsoleView: SourceView): SourceRead {
  const { site, lifecycle, googleIndexingApi } = input
  if (!site)
    return { _tag: 'not_read' }

  if (!site.gscdumpSiteId) {
    const dep = parentDependencyBlock(searchConsoleView)
    return dep
      ? readOf({ access: dep, data: { _tag: 'none' }, work: { _tag: 'idle' } }, lifecycle.readAt)
      : { _tag: 'not_read' }
  }

  const holdPause = parentHoldPause(searchConsoleView)
  if (holdPause)
    return readOf({ access: { _tag: 'linked' }, data: { _tag: 'none' }, work: holdPause }, lifecycle.readAt)

  const parentAccess = parentDependencyBlock(searchConsoleView)
  if (!googleIndexingApi || googleIndexingApi.status === 'idle' || googleIndexingApi.status === 'loading') {
    return parentAccess
      ? readOf({ access: parentAccess, data: { _tag: 'none' }, work: { _tag: 'idle' } }, lifecycle.readAt)
      : { _tag: 'not_read' }
  }

  if (googleIndexingApi.status === 'error')
    return { _tag: 'read_failed', lastKnown: null }

  switch (googleIndexingApi.grantTag) {
    case 'unavailable':
      return readOf({
        access: { _tag: 'not_applicable', reason: 'not_enabled' },
        data: { _tag: 'none' },
        work: { _tag: 'idle' },
      }, lifecycle.readAt)
    case 'missing':
      return readOf({
        access: { _tag: 'unlinked', gap: 'grant_missing' },
        data: { _tag: 'none' },
        work: { _tag: 'idle' },
      }, lifecycle.readAt)
    case 'rejected':
      return readOf({
        access: { _tag: 'broken', fault: 'reauth_required' },
        data: googleIndexingApi.hasReceipts
          ? { _tag: 'held', covers: null, lastRowAt: null, freshUntil: null, complete: true }
          : { _tag: 'none' },
        work: { _tag: 'idle' },
      }, lifecycle.readAt)
    case 'active':
      return readOf({
        access: { _tag: 'linked' },
        data: { _tag: 'live' },
        work: { _tag: 'idle' },
      }, lifecycle.readAt)
    default:
      return { _tag: 'not_read' }
  }
}

function sourceNeedsAttention(view: SourceView): boolean {
  switch (view._tag) {
    case 'sync_failed':
    case 'paused':
    case 'unconnected':
      return true
    case 'unknown':
      return view.why === 'read_failed' || view.why === 'newer_server'
    case 'ready':
    case 'no_data': {
      const notice = leadNotice(view)
      return notice !== null && notice !== 'quiet'
    }
    default:
      return false
  }
}

/**
 * Pure projection of Request Indexing's 6 Sources for one Site.
 *
 * Uses gscdump v9.5.0 `dataStates` first, then Site connection & lifecycle state,
 * plus optional `site_moved` and source-specific signals.
 */
export function projectSiteSourceHealth(
  input: ProjectSiteSourceHealthInput,
  now: number,
): SiteSourceHealthReport {
  const siteMove = input.siteMove ?? { _tag: 'none' }
  const searchConsoleRead = projectSearchConsole(input)
  const searchConsoleView = viewOfRead(searchConsoleRead, now)

  const reads: Record<RequestIndexingSourceId, SourceRead> = {
    'search-console': searchConsoleRead,
    'indexing': projectIndexing(input, searchConsoleView),
    'sitemaps': projectSitemaps(input, searchConsoleView),
    'bing': projectBing(input, searchConsoleView),
    'indexnow': projectIndexNow(input, searchConsoleView),
    'google-indexing-api': projectGoogleIndexingApi(input, searchConsoleView),
  }

  const sources = Object.fromEntries(
    REQUEST_INDEXING_SOURCES.map((id) => {
      const read = reads[id]
      const view = id === 'search-console' ? searchConsoleView : viewOfRead(read, now)
      return [id, { id, read, view, needsAttention: sourceNeedsAttention(view) } satisfies ProjectedSourceHealth]
    }),
  ) as Record<RequestIndexingSourceId, ProjectedSourceHealth>

  const attention = REQUEST_INDEXING_SOURCES.filter(id => sources[id].needsAttention)

  return {
    sources,
    order: REQUEST_INDEXING_SOURCES,
    attention,
    siteMove,
  }
}

export type { SourceFacts, SourceRead, SourceRegions, SourceView }
