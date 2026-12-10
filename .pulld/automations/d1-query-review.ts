export const secrets = ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID'] as const

const DEFAULT_CLOUDFLARE_API = 'https://api.cloudflare.com/client/v4'
const DEFAULT_READ_ROWS_THRESHOLD = 1_000_000
const DEFAULT_WRITE_ROWS_THRESHOLD = 100_000
const DEFAULT_DURATION_MS_THRESHOLD = 60_000
const DEFAULT_REGRESSION_RATIO = 1.5
const REGRESSION_MIN_READ_ROWS = 10_000
const REGRESSION_MIN_WRITE_ROWS = 1_000
const REGRESSION_MIN_DURATION_MS = 1_000

const D1_ORDER_BY_CLAUSES = [
  'sum_rowsRead_DESC',
  'sum_rowsWritten_DESC',
  'sum_queryDurationMs_DESC',
] as const

type D1OrderByClause = (typeof D1_ORDER_BY_CLAUSES)[number]

function buildD1QueriesGraphql(orderBy: D1OrderByClause): string {
  return `
query D1Queries($accountTag: string!, $databaseId: string!, $dateStart: Date!, $dateEnd: Date!, $limit: uint64!) {
  viewer {
    accounts(filter: { accountTag: $accountTag }) {
      d1QueriesAdaptiveGroups(
        filter: { date_geq: $dateStart, date_leq: $dateEnd, databaseId: $databaseId }
        limit: $limit
        orderBy: [${orderBy}]
      ) {
        dimensions {
          databaseId
          query
        }
        count
        sum {
          rowsRead
          rowsWritten
          queryDurationMs
        }
        avg {
          rowsRead
          rowsWritten
          queryDurationMs
        }
      }
    }
  }
}
`.trim()
}

interface CloudflareD1Database {
  uuid: string
  name: string
}

interface CloudflareD1Group {
  dimensions?: {
    databaseId?: string
    query?: string
  }
  count?: number
  sum?: {
    rowsRead?: number
    rowsWritten?: number
    queryDurationMs?: number
    durationMs?: number
  }
  avg?: {
    rowsRead?: number
    rowsWritten?: number
    queryDurationMs?: number
    durationMs?: number
  }
}

interface AggregatedQuery {
  databaseId: string
  databaseName: string
  queryPattern: string
  count: number
  rowsRead: number
  rowsWritten: number
  durationMs: number
}

interface FlaggedD1Query {
  databaseId: string
  databaseName: string
  queryPattern: string
  reasons: string[]
  current: { count: number, rowsRead: number, rowsWritten: number, durationMs: number }
  prior: { count: number, rowsRead: number, rowsWritten: number, durationMs: number }
}

interface ToolRunContext {
  readonly secrets?: Readonly<Record<string, string>>
  readonly env?: Readonly<Record<string, string>>
  readonly fetch?: typeof globalThis.fetch
}

interface StateIssue {
  readonly number: number
  readonly title: string
  readonly body: string
  readonly updatedAt?: string
}

interface AutomationContext extends ToolRunContext {
  readonly stateIssue: StateIssue | null
}

function cloudflareApiBase(env?: Readonly<Record<string, string>>): string {
  return (env?.CLOUDFLARE_API_URL?.trim() || DEFAULT_CLOUDFLARE_API).replace(/\/+$/, '')
}

function resolveAccountId(
  env?: Readonly<Record<string, string>>,
  secretBag?: Readonly<Record<string, string>>,
): string {
  const accountId = env?.CLOUDFLARE_ACCOUNT_ID?.trim() || secretBag?.CLOUDFLARE_ACCOUNT_ID?.trim() || ''
  if (!accountId)
    throw new Error('D1 query review requires CLOUDFLARE_ACCOUNT_ID.')
  return accountId
}

function parsePositiveNumber(raw: string | undefined, fallback: number): number {
  if (!raw?.trim())
    return fallback
  const parsed = Number(raw.trim())
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

function formatUtcDate(date: Date): string {
  return date.toISOString().slice(0, 10)
}

function buildUtcDateWindows(asOfRaw?: string): {
  current: { start: string, end: string }
  prior: { start: string, end: string }
} {
  const anchor = asOfRaw && /^\d{4}-\d{2}-\d{2}$/.test(asOfRaw.trim())
    ? new Date(`${asOfRaw.trim()}T00:00:00.000Z`)
    : new Date()
  const todayUtcMs = Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth(), anchor.getUTCDate())
  const dayMs = 86_400_000
  return {
    current: {
      start: formatUtcDate(new Date(todayUtcMs - 7 * dayMs)),
      end: formatUtcDate(new Date(todayUtcMs - 1 * dayMs)),
    },
    prior: {
      start: formatUtcDate(new Date(todayUtcMs - 14 * dayMs)),
      end: formatUtcDate(new Date(todayUtcMs - 8 * dayMs)),
    },
  }
}

/**
 * Tokenizes SQLite text to remove comments and strip string, blob, and numeric literals
 * so customer values in SQL queries never enter agent context or GitHub issues.
 */
function stripSqlLiterals(rawQuery: string): string {
  const out: string[] = []
  let i = 0
  const len = rawQuery.length

  const isIdentStart = (ch: string): boolean => /[A-Z_$]/i.test(ch)
  const isIdentCont = (ch: string): boolean => /\w|\$/.test(ch)
  const isDigit = (ch: string): boolean => ch >= '0' && ch <= '9'
  const isHex = (ch: string): boolean => /[0-9a-f]/i.test(ch)

  while (i < len) {
    const ch = rawQuery[i]!
    const next = rawQuery[i + 1] ?? ''

    // Whitespace
    if (/\s/.test(ch)) {
      if (out.length > 0 && out[out.length - 1] !== ' ')
        out.push(' ')
      i++
      continue
    }

    // Line comment: -- ...
    if (ch === '-' && next === '-') {
      i += 2
      while (i < len && rawQuery[i] !== '\n')
        i++
      if (out.length > 0 && out[out.length - 1] !== ' ')
        out.push(' ')
      continue
    }

    // Block comment: /* ... */
    if (ch === '/' && next === '*') {
      i += 2
      while (i < len && !(rawQuery[i] === '*' && rawQuery[i + 1] === '/'))
        i++
      i = Math.min(len, i + 2)
      if (out.length > 0 && out[out.length - 1] !== ' ')
        out.push(' ')
      continue
    }

    // Blob literal: X'...' or x'...'
    if ((ch === 'X' || ch === 'x') && next === '\'') {
      i += 2
      while (i < len) {
        if (rawQuery[i] === '\'' && rawQuery[i + 1] === '\'') {
          i += 2
          continue
        }
        if (rawQuery[i] === '\'') {
          i++
          break
        }
        i++
      }
      out.push('?')
      continue
    }

    // Single-quoted string literal: '...' (with '' escapes)
    if (ch === '\'') {
      i++
      while (i < len) {
        if (rawQuery[i] === '\'' && rawQuery[i + 1] === '\'') {
          i += 2
          continue
        }
        if (rawQuery[i] === '\'') {
          i++
          break
        }
        i++
      }
      out.push('\'?\'')
      continue
    }

    // Quoted identifiers: "ident", `ident`, [ident]
    if (ch === '"' || ch === '`') {
      const quote = ch
      const start = i
      i++
      while (i < len) {
        if (rawQuery[i] === quote && rawQuery[i + 1] === quote) {
          i += 2
          continue
        }
        if (rawQuery[i] === quote) {
          i++
          break
        }
        i++
      }
      out.push(rawQuery.slice(start, i))
      continue
    }
    if (ch === '[') {
      const start = i
      i++
      while (i < len && rawQuery[i] !== ']')
        i++
      if (i < len)
        i++
      out.push(rawQuery.slice(start, i))
      continue
    }

    // Numeric literal: 0xHEX, decimals, scientific notation, and SQLite underscore separators
    if (isDigit(ch) || (ch === '.' && isDigit(next))) {
      const consumeDigits = (predicate: (c: string) => boolean): void => {
        while (i < len) {
          const cur = rawQuery[i]!
          if (predicate(cur)) {
            i++
            continue
          }
          if (cur === '_' && predicate(rawQuery[i + 1] ?? '')) {
            i += 2
            continue
          }
          break
        }
      }
      if (ch === '0' && (next === 'x' || next === 'X')) {
        i += 2
        consumeDigits(isHex)
      }
      else {
        consumeDigits(isDigit)
        if (rawQuery[i] === '.' && isDigit(rawQuery[i + 1] ?? '')) {
          i++
          consumeDigits(isDigit)
        }
        if (rawQuery[i] === 'e' || rawQuery[i] === 'E') {
          let expIdx = i + 1
          if (rawQuery[expIdx] === '+' || rawQuery[expIdx] === '-')
            expIdx++
          if (isDigit(rawQuery[expIdx] ?? '')) {
            i = expIdx
            consumeDigits(isDigit)
          }
        }
      }
      out.push('?')
      continue
    }

    // Unquoted identifier or keyword
    if (isIdentStart(ch)) {
      const start = i
      i++
      while (i < len && isIdentCont(rawQuery[i]!))
        i++
      out.push(rawQuery.slice(start, i))
      continue
    }

    out.push(ch)
    i++
  }

  return out.join('').trim().slice(0, 300)
}

async function listD1Databases(
  apiBase: string,
  accountId: string,
  headers: Record<string, string>,
  fetchFn: typeof globalThis.fetch,
): Promise<CloudflareD1Database[]> {
  const databases: CloudflareD1Database[] = []
  for (let page = 1; page <= 10; page++) {
    const res = await fetchFn(
      `${apiBase}/accounts/${encodeURIComponent(accountId)}/d1/database?per_page=100&page=${page}`,
      { headers },
    )
    if (!res.ok)
      throw new Error(`Cloudflare D1 database inventory failed with HTTP ${res.status}.`)
    const payload = await res.json() as {
      success?: boolean
      result?: CloudflareD1Database[]
      result_info?: { total_pages?: number }
    }
    if (payload.success === false)
      throw new Error('Cloudflare D1 database inventory returned an API error.')
    const rows = payload.result ?? []
    databases.push(...rows)
    const totalPages = payload.result_info?.total_pages ?? 1
    if (page >= totalPages || rows.length === 0)
      break
  }
  return databases
}

async function resolveScopedDatabases(
  apiBase: string,
  accountId: string,
  headers: Record<string, string>,
  fetchFn: typeof globalThis.fetch,
  env?: Readonly<Record<string, string>>,
): Promise<CloudflareD1Database[]> {
  const allDatabases = await listD1Databases(apiBase, accountId, headers, fetchFn)
  const explicitFilter = env?.D1_DATABASE_IDS?.trim()
    ? new Set(env.D1_DATABASE_IDS.split(',').map(item => item.trim()).filter(Boolean))
    : null

  return allDatabases.filter((db) => {
    if (explicitFilter)
      return explicitFilter.has(db.uuid) || explicitFilter.has(db.name)
    return !/(?:^|[-_])(?:preview|dev|local|staging)(?:$|[-_])/i.test(db.name)
  })
}

async function queryD1DatabaseWindow(
  apiBase: string,
  accountId: string,
  databaseId: string,
  headers: Record<string, string>,
  fetchFn: typeof globalThis.fetch,
  window: { start: string, end: string },
  orderBy: D1OrderByClause,
  limit = 100,
): Promise<CloudflareD1Group[]> {
  const res = await fetchFn(`${apiBase}/graphql`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      query: buildD1QueriesGraphql(orderBy),
      variables: {
        accountTag: accountId,
        databaseId,
        dateStart: window.start,
        dateEnd: window.end,
        limit,
      },
    }),
  })
  if (!res.ok)
    throw new Error(`Cloudflare D1 GraphQL query failed with HTTP ${res.status}.`)
  const payload = await res.json() as {
    errors?: Array<{ message?: string }>
    data?: {
      viewer?: {
        accounts?: Array<{ d1QueriesAdaptiveGroups?: CloudflareD1Group[] }>
      }
    }
  }
  if (Array.isArray(payload.errors) && payload.errors.length > 0)
    throw new Error(`Cloudflare D1 GraphQL error: ${payload.errors[0]?.message ?? 'unknown error'}.`)
  return payload.data?.viewer?.accounts?.[0]?.d1QueriesAdaptiveGroups ?? []
}

async function collectDatabaseQueries(
  apiBase: string,
  accountId: string,
  databases: readonly CloudflareD1Database[],
  headers: Record<string, string>,
  fetchFn: typeof globalThis.fetch,
  window: { start: string, end: string },
  limit = 100,
): Promise<Map<string, AggregatedQuery>> {
  const map = new Map<string, AggregatedQuery>()

  for (const db of databases) {
    // Query top groups per metric so read ranking never hides write or duration violations.
    const rankedSets = await Promise.all(
      D1_ORDER_BY_CLAUSES.map(orderBy =>
        queryD1DatabaseWindow(apiBase, accountId, db.uuid, headers, fetchFn, window, orderBy, limit),
      ),
    )

    // Deduplicate raw SQL rows returned across multiple orderings before summing normalized patterns.
    const seenRawQueries = new Set<string>()
    for (const groups of rankedSets) {
      for (const group of groups) {
        const rawQuery = group.dimensions?.query ?? ''
        const rowDbId = group.dimensions?.databaseId?.trim() || db.uuid
        if (rowDbId !== db.uuid || !rawQuery)
          continue
        const rawKey = `${rowDbId}\0${rawQuery}`
        if (seenRawQueries.has(rawKey))
          continue
        seenRawQueries.add(rawKey)

        const queryPattern = stripSqlLiterals(rawQuery)
        if (!queryPattern)
          continue
        const key = `${db.uuid}\0${queryPattern}`
        const count = Number(group.count ?? 0)
        const rowsRead = Number(group.sum?.rowsRead ?? 0)
        const rowsWritten = Number(group.sum?.rowsWritten ?? 0)
        const durationMs = Number(group.sum?.queryDurationMs ?? group.sum?.durationMs ?? 0)
        const existing = map.get(key)
        if (existing) {
          existing.count += count
          existing.rowsRead += rowsRead
          existing.rowsWritten += rowsWritten
          existing.durationMs += durationMs
        }
        else {
          map.set(key, {
            databaseId: db.uuid,
            databaseName: db.name,
            queryPattern,
            count,
            rowsRead,
            rowsWritten,
            durationMs,
          })
        }
      }
    }
  }

  return map
}

export const tools = {
  'cf-d1-query-summary': {
    description: 'Fetch Cloudflare D1 GraphQL query aggregates for one scoped production database with SQL literals stripped.',
    args: {
      databaseId: { type: 'string', required: true, description: 'Cloudflare D1 database UUID within configured scope.' },
      days: { type: 'int', required: false, min: 1, max: 30, description: 'Trailing complete UTC days (1-30, default 7).' },
    },
    secrets: ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID'],
    async run(args: { databaseId: string, days?: number }, ctx: ToolRunContext) {
      const apiBase = cloudflareApiBase(ctx.env)
      const accountId = resolveAccountId(ctx.env, ctx.secrets)
      const fetchFn = ctx.fetch ?? globalThis.fetch
      const headers = { Authorization: `Bearer ${ctx.secrets?.CLOUDFLARE_API_TOKEN ?? ''}` }
      const targetId = args.databaseId.trim()

      const scoped = await resolveScopedDatabases(apiBase, accountId, headers, fetchFn, ctx.env)
      const matched = scoped.find(db => db.uuid === targetId)
      if (!matched)
        throw new Error(`D1 database "${targetId}" is outside the configured review scope.`)

      const days = typeof args.days === 'number' && Number.isSafeInteger(args.days) && args.days >= 1 && args.days <= 30
        ? args.days
        : 7
      const now = new Date()
      const todayUtcMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
      const window = {
        start: formatUtcDate(new Date(todayUtcMs - days * 86_400_000)),
        end: formatUtcDate(new Date(todayUtcMs - 86_400_000)),
      }
      const aggregated = await collectDatabaseQueries(apiBase, accountId, [matched], headers, fetchFn, window, 100)
      const allRows = [...aggregated.values()]
      // Reserve top slots across reads, writes, and duration so write/duration leaders are never truncated.
      const selected = new Map<string, AggregatedQuery>()
      const addLeaders = (sorted: AggregatedQuery[], quota: number): void => {
        for (const row of sorted.slice(0, quota))
          selected.set(row.queryPattern, row)
      }
      addLeaders([...allRows].sort((a, b) => b.rowsRead - a.rowsRead), 9)
      addLeaders([...allRows].sort((a, b) => b.rowsWritten - a.rowsWritten), 8)
      addLeaders([...allRows].sort((a, b) => b.durationMs - a.durationMs), 8)
      for (const row of [...allRows].sort((a, b) => (b.rowsRead - a.rowsRead) || (b.rowsWritten - a.rowsWritten) || (b.durationMs - a.durationMs))) {
        if (selected.size >= 25)
          break
        selected.set(row.queryPattern, row)
      }
      return { databaseId: matched.uuid, databaseName: matched.name, window, queries: [...selected.values()] }
    },
  },
} as const

export default async function d1QueryReview(ctx: AutomationContext) {
  const apiBase = cloudflareApiBase(ctx.env)
  const accountId = resolveAccountId(ctx.env, ctx.secrets)
  const fetchFn = ctx.fetch ?? globalThis.fetch
  const headers = { Authorization: `Bearer ${ctx.secrets?.CLOUDFLARE_API_TOKEN ?? ''}` }

  const readRowsThreshold = parsePositiveNumber(ctx.env?.D1_READ_ROWS_THRESHOLD, DEFAULT_READ_ROWS_THRESHOLD)
  const writeRowsThreshold = parsePositiveNumber(ctx.env?.D1_WRITE_ROWS_THRESHOLD, DEFAULT_WRITE_ROWS_THRESHOLD)
  const durationMsThreshold = parsePositiveNumber(ctx.env?.D1_DURATION_MS_THRESHOLD, DEFAULT_DURATION_MS_THRESHOLD)
  const regressionRatio = parsePositiveNumber(ctx.env?.D1_REGRESSION_RATIO, DEFAULT_REGRESSION_RATIO)

  const scopedDatabases = await resolveScopedDatabases(apiBase, accountId, headers, fetchFn, ctx.env)

  if (scopedDatabases.length === 0) {
    return ctx.stateIssue
      ? { closeStateIssue: true, title: 'D1 query review: no scoped databases', body: 'No matching production D1 databases were found.' }
      : null
  }

  const windows = buildUtcDateWindows(ctx.env?.D1_AS_OF_DATE)

  const [currentMap, priorMap] = await Promise.all([
    collectDatabaseQueries(apiBase, accountId, scopedDatabases, headers, fetchFn, windows.current),
    collectDatabaseQueries(apiBase, accountId, scopedDatabases, headers, fetchFn, windows.prior),
  ])

  const flagged: FlaggedD1Query[] = []
  for (const [key, current] of currentMap.entries()) {
    const prior = priorMap.get(key) ?? {
      databaseId: current.databaseId,
      databaseName: current.databaseName,
      queryPattern: current.queryPattern,
      count: 0,
      rowsRead: 0,
      rowsWritten: 0,
      durationMs: 0,
    }
    const reasons: string[] = []
    if (current.rowsRead >= readRowsThreshold)
      reasons.push(`high-rows-read (${current.rowsRead})`)
    if (current.rowsWritten >= writeRowsThreshold)
      reasons.push(`high-rows-written (${current.rowsWritten})`)
    if (current.durationMs >= durationMsThreshold)
      reasons.push(`high-duration-ms (${Math.round(current.durationMs)})`)

    if (prior.rowsRead > 0 && current.rowsRead >= REGRESSION_MIN_READ_ROWS && current.rowsRead / prior.rowsRead >= regressionRatio)
      reasons.push(`rows-read-regression (${(current.rowsRead / prior.rowsRead).toFixed(2)}x)`)
    if (prior.rowsWritten > 0 && current.rowsWritten >= REGRESSION_MIN_WRITE_ROWS && current.rowsWritten / prior.rowsWritten >= regressionRatio)
      reasons.push(`rows-written-regression (${(current.rowsWritten / prior.rowsWritten).toFixed(2)}x)`)
    if (prior.durationMs > 0 && current.durationMs >= REGRESSION_MIN_DURATION_MS && current.durationMs / prior.durationMs >= regressionRatio)
      reasons.push(`duration-regression (${(current.durationMs / prior.durationMs).toFixed(2)}x)`)

    if (reasons.length > 0) {
      flagged.push({
        databaseId: current.databaseId,
        databaseName: current.databaseName,
        queryPattern: current.queryPattern,
        reasons,
        current: {
          count: current.count,
          rowsRead: current.rowsRead,
          rowsWritten: current.rowsWritten,
          durationMs: Math.round(current.durationMs),
        },
        prior: {
          count: prior.count,
          rowsRead: prior.rowsRead,
          rowsWritten: prior.rowsWritten,
          durationMs: Math.round(prior.durationMs),
        },
      })
    }
  }

  flagged.sort((a, b) => (b.current.rowsRead - a.current.rowsRead) || (b.current.durationMs - a.current.durationMs))

  if (flagged.length === 0) {
    return ctx.stateIssue
      ? {
          closeStateIssue: true,
          title: 'D1 query review: query costs healthy',
          body: `All ${scopedDatabases.length} scoped D1 databases are within cost and 7-day regression thresholds.`,
        }
      : null
  }

  return {
    prompt: [
      'Review the high-cost and regressed Cloudflare D1 queries in `.pulld-context.json` (SQL literals and comments have been stripped; keep production read-only).',
      'Use `pulld tool cf-d1-query-summary --database-id <uuid>` to drill into a scoped database if needed.',
      'Trace expensive queries to source code, schema, and indexes, verify improved plans locally with fixtures, propose a minimal verified fix PR when practical, and update the tracking issue.',
    ].join(' '),
    context: {
      windows,
      databases: scopedDatabases.map(db => ({ uuid: db.uuid, name: db.name })),
      flaggedQueries: flagged.slice(0, 20).map(item => ({
        databaseId: item.databaseId,
        databaseName: item.databaseName,
        queryPattern: item.queryPattern,
        reasons: item.reasons,
        current: item.current,
        prior: item.prior,
      })),
    },
    allowedTools: ['cf-d1-query-summary'],
    allowedOutputs: ['propose_patch', 'upsert_issue', 'comment'],
    priority: 5,
  }
}
