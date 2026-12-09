const SENTRY_API = 'https://sentry.io/api/0'
const SENTRY_ORG = 'harlan-zw'
const SENTRY_PROJECT = 'request-indexing'
const WEEKLY_REFRESH_MS = 7 * 24 * 60 * 60 * 1000
const SENSITIVE_EXTRA_KEY = /token|secret|key|pass|auth|cookie|email|ip|header|session|dsn|signature/i

interface SentryToolContext {
  readonly secrets?: Readonly<Record<string, string>>
  readonly fetch?: typeof globalThis.fetch
}

interface SentryStateIssue {
  readonly number: number
  readonly title: string
  readonly body: string
  readonly updatedAt?: string
}

interface SentryAutomationContext extends SentryToolContext {
  readonly stateIssue: SentryStateIssue | null
}

interface SentryIssuePayload {
  readonly id: string
  readonly shortId?: string
  readonly title: string
  readonly culprit?: string
  readonly level?: string
  readonly status?: string
  readonly count?: string
  readonly userCount?: number
  readonly firstSeen?: string
  readonly lastSeen?: string
  readonly permalink?: string
  readonly project?: { readonly slug?: string }
}

interface SentryStackFrame {
  readonly filename?: string
  readonly function?: string
  readonly lineNo?: number
  readonly colNo?: number
  readonly inApp?: boolean
  readonly context_line?: string
  readonly contextLine?: string
  readonly pre_context?: readonly string[]
  readonly preContext?: readonly string[]
  readonly post_context?: readonly string[]
  readonly postContext?: readonly string[]
}

interface SentryEventPayload {
  readonly eventID?: string
  readonly dateCreated?: string
  readonly message?: string
  readonly release?: { readonly version?: string } | string | null
  readonly tags?: ReadonlyArray<{ readonly key?: string, readonly value?: string }>
  readonly context?: Readonly<Record<string, unknown>>
  readonly entries?: ReadonlyArray<{
    readonly type?: string
    readonly data?: {
      readonly values?: ReadonlyArray<{
        readonly type?: string
        readonly value?: string
        readonly stacktrace?: { readonly frames?: readonly SentryStackFrame[] }
      }>
    }
  }>
}

function trimLines(lines: readonly string[] | undefined, limit: number, fromEnd: boolean): string[] {
  if (!Array.isArray(lines) || lines.length === 0)
    return []
  const sliced = fromEnd
    ? lines.slice(-limit)
    : lines.slice(0, limit)
  return sliced
    .filter((line): line is string => typeof line === 'string')
    .map(line => line.slice(0, 240))
}

function sanitizeExtra(extra: Readonly<Record<string, unknown>> | undefined): Record<string, string | number | boolean> {
  if (!extra || typeof extra !== 'object')
    return {}
  const out: Record<string, string | number | boolean> = {}
  for (const [key, value] of Object.entries(extra)) {
    if (Object.keys(out).length >= 8)
      break
    if (SENSITIVE_EXTRA_KEY.test(key))
      continue
    if (typeof value === 'string')
      out[key] = value.slice(0, 200)
    else if (typeof value === 'number' || typeof value === 'boolean')
      out[key] = value
  }
  return out
}

function isTrackedInBody(body: string, issue: { readonly id: string, readonly shortId: string }): boolean {
  if (issue.shortId && body.includes(issue.shortId))
    return true
  return issue.id.length > 0 && body.includes(issue.id)
}

function shouldSkipUnchanged(
  issues: ReadonlyArray<{ readonly id: string, readonly shortId: string }>,
  stateIssue: SentryStateIssue | null,
  nowMs: number = Date.now(),
): boolean {
  if (!stateIssue)
    return false
  const updatedMs = stateIssue.updatedAt ? Date.parse(stateIssue.updatedAt) : Number.NaN
  if (!Number.isFinite(updatedMs) || nowMs - updatedMs >= WEEKLY_REFRESH_MS)
    return false
  return issues.every(issue => isTrackedInBody(stateIssue.body, issue))
}

function summarizeEvent(event: SentryEventPayload) {
  const allowedTagKeys = new Set([
    'environment',
    'level',
    'release',
    'runtime',
    'browser',
    'url',
    'transaction',
    'handled',
  ])
  const tags = (event.tags ?? [])
    .filter(tag => typeof tag.key === 'string' && allowedTagKeys.has(tag.key) && typeof tag.value === 'string')
    .map(tag => ({ key: tag.key!, value: tag.value! }))

  const exceptions = (event.entries ?? [])
    .filter(entry => entry.type === 'exception')
    .flatMap(entry => entry.data?.values ?? [])
    .slice(0, 3)
    .map(ex => ({
      type: ex.type ?? '',
      value: ex.value ?? '',
      frames: (ex.stacktrace?.frames ?? []).slice(-12).map((frame) => {
        const contextLine = frame.context_line ?? frame.contextLine
        const preContext = trimLines(frame.pre_context ?? frame.preContext, 3, true)
        const postContext = trimLines(frame.post_context ?? frame.postContext, 3, false)
        return {
          filename: frame.filename ?? '',
          function: frame.function ?? '',
          lineNo: frame.lineNo ?? null,
          colNo: frame.colNo ?? null,
          inApp: frame.inApp === true,
          ...(preContext.length > 0 ? { preContext } : {}),
          ...(contextLine ? { contextLine: contextLine.slice(0, 240) } : {}),
          ...(postContext.length > 0 ? { postContext } : {}),
        }
      }),
    }))

  const extra = sanitizeExtra(event.context)

  return {
    eventID: event.eventID ?? '',
    dateCreated: event.dateCreated ?? '',
    message: event.message ?? '',
    release: typeof event.release === 'string'
      ? event.release
      : (event.release?.version ?? ''),
    tags,
    ...(Object.keys(extra).length > 0 ? { extra } : {}),
    exceptions,
  }
}

export const secrets = ['SENTRY_READ_TOKEN'] as const

export const tools = {
  'sentry-issue': {
    description: 'Fetch allowlisted triage details, source lines, and stack frames for one requestindexing.com Sentry issue.',
    args: {
      issueId: { type: 'string', required: true, description: 'Numeric Sentry issue ID.' },
    },
    secrets: ['SENTRY_READ_TOKEN'],
    async run(args: { issueId: string }, ctx: SentryToolContext) {
      if (!/^\d{1,32}$/.test(args.issueId))
        throw new Error('issueId must be a numeric Sentry issue ID.')
      const fetchFn = ctx.fetch ?? globalThis.fetch
      const headers = { Authorization: `Bearer ${ctx.secrets?.SENTRY_READ_TOKEN ?? ''}` }
      const issueId = encodeURIComponent(args.issueId)

      const issueRes = await fetchFn(`${SENTRY_API}/organizations/${SENTRY_ORG}/issues/${issueId}/`, { headers })
      if (!issueRes.ok)
        throw new Error(`Sentry issue lookup failed with HTTP ${issueRes.status}.`)

      const issue = await issueRes.json() as SentryIssuePayload
      if (issue.project?.slug !== SENTRY_PROJECT)
        throw new Error(`Sentry issue ${args.issueId} does not belong to project "${SENTRY_PROJECT}".`)

      const eventRes = await fetchFn(`${SENTRY_API}/organizations/${SENTRY_ORG}/issues/${issueId}/events/latest/`, { headers })
      if (!eventRes.ok && eventRes.status !== 404)
        throw new Error(`Sentry latest-event lookup failed with HTTP ${eventRes.status}.`)

      const latestEvent = eventRes.ok
        ? summarizeEvent(await eventRes.json() as SentryEventPayload)
        : null

      return {
        issue: {
          id: issue.id,
          shortId: issue.shortId ?? '',
          title: issue.title,
          culprit: issue.culprit ?? '',
          level: issue.level ?? '',
          status: issue.status ?? '',
          count: issue.count ?? '',
          userCount: issue.userCount ?? 0,
          firstSeen: issue.firstSeen ?? '',
          lastSeen: issue.lastSeen ?? '',
          permalink: issue.permalink ?? '',
          project: issue.project?.slug ?? '',
        },
        latestEvent,
      }
    },
  },
} as const

export default async function sentryCheckin(ctx: SentryAutomationContext) {
  const fetchFn = ctx.fetch ?? globalThis.fetch
  const res = await fetchFn(
    `${SENTRY_API}/projects/${SENTRY_ORG}/${SENTRY_PROJECT}/issues/?query=is:unresolved&sort=freq&limit=5`,
    {
      headers: { Authorization: `Bearer ${ctx.secrets?.SENTRY_READ_TOKEN ?? ''}` },
    },
  )
  if (!res.ok)
    throw new Error(`Sentry check-in failed with HTTP ${res.status}.`)

  const rawIssues = await res.json() as SentryIssuePayload[]
  if (rawIssues.length === 0) {
    return ctx.stateIssue
      ? { closeStateIssue: true, title: 'Sentry check-in: inbox zero', body: 'No unresolved Sentry issues remain.' }
      : null
  }

  const issues = rawIssues.map(issue => ({
    id: issue.id,
    shortId: issue.shortId ?? '',
    title: issue.title,
    count: issue.count ?? '',
    culprit: issue.culprit ?? '',
    lastSeen: issue.lastSeen ?? '',
    permalink: issue.permalink ?? '',
  }))

  if (shouldSkipUnchanged(issues, ctx.stateIssue))
    return null

  return {
    prompt: 'Triage the top unresolved requestindexing.com Sentry issues in .pulld-context.json. Use `pulld tool sentry-issue --issue-id <id>` to inspect stack frames and error metadata, propose a minimal verified fix PR for the highest-impact root cause when practical, and update the tracking issue with `upsert_issue` (include each triaged issue shortId and Sentry permalink).',
    context: { org: SENTRY_ORG, project: SENTRY_PROJECT, issues },
    allowedTools: ['sentry-issue', 'pr-list'],
    allowedOutputs: ['propose_patch', 'upsert_issue', 'comment'],
    priority: 10,
  }
}
