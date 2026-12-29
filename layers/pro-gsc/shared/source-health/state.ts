/**
 * Unified Source Health state model (`{ access, data, work }`) for Request Indexing.
 *
 * Ported from `nuxtseo.com/modules/pro-features/src/runtime/shared/sources/state.ts`
 * and adapted to Request Indexing's 6 Sources. Every decision here is pure:
 * pass `now` and the time of the read alongside stored facts.
 */

export const REQUEST_INDEXING_SOURCES = [
  'search-console',
  'indexing',
  'sitemaps',
  'bing',
  'indexnow',
  'google-indexing-api',
] as const

export type RequestIndexingSourceId = typeof REQUEST_INDEXING_SOURCES[number]

export type SourceNotice
  = | 'broken'
    | 'site_moved'
    | 'disconnected'
    | 'paused'
    | 'ended'
    | 'refresh_failed'
    | 'stale'
    | 'partial'
    | 'quiet'
    | 'refreshing'

/** Can we ask this Source? */
export type SourceAccess
  = | { _tag: 'not_applicable', reason: string }
    | { _tag: 'unlinked', gap: string, via?: RequestIndexingSourceId }
    | { _tag: 'linked' }
    /** Access that a person must repair. A provider error is `work: failed`. */
    | { _tag: 'broken', fault: string, via?: RequestIndexingSourceId }

/** What do we hold? */
export type SourceData
  = | { _tag: 'none' }
    /** The page asks the provider directly, so there is nothing to wait for. */
    | { _tag: 'live' }
    /**
     * `complete` means the whole history was checked, not only a preview.
     * `askedAt` is null when nobody stored the time of the answer.
     */
    | { _tag: 'empty', askedAt: number | null, freshUntil: number | null, complete: boolean }
    | {
      _tag: 'held'
      /** The unbroken span the Source can answer for, as UTC start of first and last day. */
      covers: { from: number, to: number } | null
      /** The newest day that has a row. Null when unknown. */
      lastRowAt: number | null
      /** Null when the age is unknown or the data does not age. */
      freshUntil: number | null
      complete: boolean
    }

/** Why a Source stopped working. */
export type SourceFailure = 'provider' | 'quota' | 'ours' | 'site'

/** What is on its way? */
export type SourceWork
  = | { _tag: 'idle' }
    /** `since` is a stored fact, such as the time of last progress. Never the reader's clock. */
    | { _tag: 'moving', step: 'queued' | 'running' | 'preparing', since: number, waitMs: number }
    | { _tag: 'paused', by: string }
    | { _tag: 'failed', cause: SourceFailure }

export interface SourceRegions {
  access: SourceAccess
  data: SourceData
  work: SourceWork
}

/** Regions with the time of the read, taken before the query. */
export interface SourceFacts {
  regions: SourceRegions
  readAt: number
}

/** What a reader returns for one Source of one Site. */
export type SourceRead
  = | { _tag: 'read', facts: SourceFacts }
    /** This look failed. `lastKnown` is the last good answer, when one is stored. */
    | { _tag: 'read_failed', lastKnown: SourceFacts | null }
    /** Nobody looked yet, or the Source is switched off. */
    | { _tag: 'not_read' }

/** A failure that `viewOf` itself can name, beside the ones a reader reports. */
export type SourceWorkCause = SourceFailure | 'overdue' | 'not_started'

export type SourceView
  = | { _tag: 'unknown', why: 'read_failed' | 'not_read' | 'newer_server' | 'no_report' }
    | { _tag: 'not_applicable', reason: string }
    | { _tag: 'unconnected', gap: string, via?: RequestIndexingSourceId }
    | { _tag: 'sync_failed', region: 'access', cause: string, via?: RequestIndexingSourceId }
    | { _tag: 'sync_failed', region: 'work', cause: SourceWorkCause, since: number | null }
    | { _tag: 'paused', by: string }
    | { _tag: 'pending', step: 'queued' | 'running' | 'preparing', since: number }
    | { _tag: 'no_data', askedAt: number | null, notices: readonly SourceNotice[], work: SourceWork }
    | {
      _tag: 'ready'
      data: 'held' | 'live'
      covers: { from: number, to: number } | null
      lastRowAt: number | null
      notices: readonly SourceNotice[]
      /** The regions beside the data. A notice has its cause here. */
      access: SourceAccess
      work: SourceWork
    }

/** Older rows exist, and the newest one is at least this far behind the covered days. */
export const QUIET_AFTER_MS = 28 * 86_400_000

const NOTICE_ORDER = Object.keys({
  broken: true,
  site_moved: true,
  disconnected: true,
  paused: true,
  ended: true,
  refresh_failed: true,
  stale: true,
  partial: true,
  quiet: true,
  refreshing: true,
} satisfies Record<SourceNotice, true>) as SourceNotice[]

/** Where a notice stands. The lowest number leads. */
export function noticeRank(notice: SourceNotice): number {
  return NOTICE_ORDER.indexOf(notice)
}

const KNOWN_TAGS = {
  access: ['not_applicable', 'unlinked', 'linked', 'broken'],
  data: ['none', 'live', 'empty', 'held'],
  work: ['idle', 'moving', 'paused', 'failed'],
} as const satisfies { [Region in keyof SourceRegions]: readonly SourceRegions[Region]['_tag'][] }

/** False when a newer server sent a tag this build does not know. */
export function isKnownRegions(regions: SourceRegions): boolean {
  return (['access', 'data', 'work'] as const)
    .every(region => (KNOWN_TAGS[region] as readonly string[]).includes(regions[region]._tag))
}

/**
 * The facts to keep after a new look. An older look never replaces a newer one,
 * and an unknown tag never replaces a state this build knows.
 */
export function newerFacts(stored: SourceFacts | null, next: SourceFacts): SourceFacts {
  if (!stored)
    return next
  if (next.readAt < stored.readAt)
    return stored
  return isKnownRegions(next.regions) || !isKnownRegions(stored.regions) ? next : stored
}

function inOrder(notices: ReadonlySet<SourceNotice>): SourceNotice[] {
  return NOTICE_ORDER.filter(notice => notices.has(notice))
}

/**
 * The one view of a Source.
 *
 * 1. Data we hold is always `ready`. Trouble beside it is a notice.
 * 2. Nothing held and nothing moving is `sync_failed`, never "on its way".
 * 3. `no_data` needs a complete answer of nothing.
 * 4. Work is overdue only when a look after the deadline still found it moving.
 */
export function viewOf({ regions, readAt }: SourceFacts, now: number): SourceView {
  const { access, data, work } = regions
  const overdue = work._tag === 'moving' && readAt > work.since + work.waitMs
  const moving = work._tag === 'moving' && !overdue

  const notices = new Set<SourceNotice>()
  if (work._tag === 'paused')
    notices.add('paused')
  if (work._tag === 'failed' || overdue)
    notices.add('refresh_failed')
  if ((data._tag === 'held' || data._tag === 'empty') && data.freshUntil !== null && now > data.freshUntil)
    notices.add('stale')

  if (data._tag === 'held') {
    if (access._tag === 'broken')
      notices.add(access.fault === 'site_moved' || access.fault === 'host_mismatch' ? 'site_moved' : 'broken')
    if (access._tag === 'unlinked')
      notices.add('disconnected')
    if (access._tag === 'not_applicable')
      notices.add('ended')
    if (!data.complete)
      notices.add('partial')
    if (data.covers && data.lastRowAt !== null && data.covers.to - data.lastRowAt >= QUIET_AFTER_MS)
      notices.add('quiet')
    if (moving)
      notices.add('refreshing')
    return {
      _tag: 'ready',
      data: 'held',
      covers: data.covers,
      lastRowAt: data.lastRowAt,
      notices: inOrder(notices),
      access,
      work,
    }
  }

  if (!isKnownRegions(regions))
    return { _tag: 'unknown', why: 'newer_server' }
  if (access._tag === 'not_applicable')
    return { _tag: 'not_applicable', reason: access.reason }
  if (access._tag === 'unlinked')
    return { _tag: 'unconnected', gap: access.gap, ...(access.via && { via: access.via }) }
  if (access._tag === 'broken')
    return { _tag: 'sync_failed', region: 'access', cause: access.fault, ...(access.via && { via: access.via }) }
  if (data._tag === 'live')
    return { _tag: 'ready', data: 'live', covers: null, lastRowAt: null, notices: inOrder(notices), access, work }

  if (data._tag === 'empty' && data.complete) {
    if (moving)
      notices.add('refreshing')
    return { _tag: 'no_data', askedAt: data.askedAt, notices: inOrder(notices), work }
  }
  if (work._tag === 'paused')
    return { _tag: 'paused', by: work.by }
  if (work._tag === 'moving') {
    return overdue
      ? { _tag: 'sync_failed', region: 'work', cause: 'overdue', since: work.since }
      : { _tag: 'pending', step: work.step, since: work.since }
  }
  return {
    _tag: 'sync_failed',
    region: 'work',
    cause: work._tag === 'failed' ? work.cause : 'not_started',
    since: null,
  }
}

/**
 * The view of one look, failed looks included. A failed look keeps what the
 * last good one proved, unless a wait has already passed its deadline.
 */
export function viewOfRead(read: SourceRead, now: number): SourceView {
  if (read._tag === 'not_read')
    return { _tag: 'unknown', why: 'not_read' }
  if (read._tag === 'read')
    return viewOf(read.facts, now)
  if (!read.lastKnown)
    return { _tag: 'unknown', why: 'read_failed' }
  const { data, work } = read.lastKnown.regions
  const waitOver = data._tag !== 'held' && work._tag === 'moving' && now > work.since + work.waitMs
  return waitOver ? { _tag: 'unknown', why: 'read_failed' } : viewOf(read.lastKnown, now)
}

/** The one notice a report shows. `refreshing` belongs to the live work chip. */
export function leadNotice(view: SourceView): SourceNotice | null {
  if (view._tag !== 'ready' && view._tag !== 'no_data')
    return null
  return view.notices.find(notice => notice !== 'refreshing') ?? null
}

/**
 * The access fault of a Source as a view of its own, or null while access works.
 */
export function accessFaultOf(view: SourceView): Extract<SourceView, { _tag: 'sync_failed', region: 'access' }> | null {
  if (view._tag === 'sync_failed' && view.region === 'access')
    return view
  if (view._tag !== 'ready' || view.access._tag !== 'broken')
    return null
  const { fault, via } = view.access
  return { _tag: 'sync_failed', region: 'access', cause: fault, ...(via && { via }) }
}

/** When the data, or the answer of nothing, was current. */
export function asOf(view: SourceView): number | null {
  switch (view._tag) {
    case 'ready': return view.covers?.to ?? view.lastRowAt
    case 'no_data': return view.askedAt
    default: return null
  }
}

export type SourceAnswer = 'rows' | 'none_match' | 'none_in_period' | 'not_covered' | 'no_answer'

/**
 * What zero rows means. `ready` alone cannot say: a read may ask for 90 days
 * while the Source holds 7.
 */
export function answerOf(
  view: SourceView,
  rows: number,
  period: { from: number, to: number } | null,
  filtered: boolean,
): SourceAnswer {
  if (rows > 0)
    return 'rows'
  if (view._tag === 'no_data')
    return 'none_in_period'
  if (view._tag !== 'ready')
    return 'no_answer'
  if (period && view.data === 'held') {
    const covered = view.covers
      ? period.from >= view.covers.from
      && period.from <= view.covers.to
      && (period.to <= view.covers.to || !view.notices.includes('stale'))
      : !view.notices.includes('partial')
    if (!covered)
      return 'not_covered'
  }
  return filtered ? 'none_match' : 'none_in_period'
}
