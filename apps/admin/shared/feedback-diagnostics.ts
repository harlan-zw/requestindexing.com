import { readableUserAgent } from '@nuxtseo/pro-shell/shared/feedback'

export interface FeedbackDiagnosticRow {
  readonly key: string
  readonly label: string
  readonly value: string
  readonly title?: string
}

export interface FeedbackDiagnostics {
  readonly rows: readonly FeedbackDiagnosticRow[]
  readonly clientErrors: readonly string[]
}

function readScalar(metadata: Record<string, unknown> | null | undefined, key: string): string | null {
  const value = metadata?.[key]
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed.length > 0 ? trimmed : null
  }
  if (typeof value === 'number' && Number.isFinite(value))
    return String(value)
  return null
}

export function readFeedbackSource(metadata: Record<string, unknown> | null | undefined): string {
  return readScalar(metadata, 'source') ?? readScalar(metadata, 'type') ?? ''
}

export function extractFeedbackDiagnostics(metadata: Record<string, unknown> | null | undefined): FeedbackDiagnostics {
  if (!metadata)
    return { rows: [], clientErrors: [] }

  const rows: FeedbackDiagnosticRow[] = []
  const source = readFeedbackSource(metadata)
  if (source)
    rows.push({ key: 'source', label: 'Source', value: source })

  const fields: ReadonlyArray<readonly [key: string, label: string]> = [
    ['intent', 'Intent'],
    ['reason', 'Reason'],
    ['sentiment', 'Sentiment'],
    ['siteId', 'Site ID'],
    ['toolId', 'Tool ID'],
    ['teamId', 'Team ID'],
    ['viewport', 'Viewport'],
  ]
  for (const [key, label] of fields) {
    const value = readScalar(metadata, key)
    if (value)
      rows.push({ key, label, value })
  }

  const userAgent = readScalar(metadata, 'userAgent')
  if (userAgent) {
    rows.push({
      key: 'userAgent',
      label: 'User agent',
      value: readableUserAgent(userAgent),
      title: userAgent,
    })
  }

  const rawErrors = metadata.clientErrors
  const clientErrors = Array.isArray(rawErrors)
    ? rawErrors.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
    : []

  return { rows, clientErrors }
}
