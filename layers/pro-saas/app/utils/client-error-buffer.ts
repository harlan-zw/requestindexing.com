import {
  MAX_CLIENT_ERROR_LENGTH,
  MAX_CLIENT_ERRORS,
  sanitizeClientDiagnosticText,
  stripDiagnosticUrl,
} from '../../shared/client-diagnostics'

export { sanitizeClientDiagnosticText, stripDiagnosticUrl }

// Ring buffer of recent client errors for bug report diagnostics.
// Populated by the client-error-capture plugin and proFetch; read when the feedback drawer opens.

const buffer: string[] = []

function safeReadProp(record: Record<string, unknown>, key: string): unknown {
  try {
    return record[key]
  }
  catch {
    return undefined
  }
}

function isErrorValue(value: unknown): value is Error {
  try {
    return value instanceof Error
  }
  catch {
    return false
  }
}

function readStringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = safeReadProp(record, key)
  if (typeof value !== 'string')
    return undefined
  const trimmed = value.trim()
  return trimmed || undefined
}

function readStatusField(record: Record<string, unknown>): number | undefined {
  const statusCode = safeReadProp(record, 'statusCode')
  if (typeof statusCode === 'number' && Number.isFinite(statusCode))
    return statusCode
  const status = safeReadProp(record, 'status')
  if (typeof status === 'number' && Number.isFinite(status))
    return status
  return undefined
}

function readCodeField(record: Record<string, unknown>): string | undefined {
  const code = safeReadProp(record, 'code')
  if (typeof code === 'string') {
    const trimmed = code.trim()
    return trimmed || undefined
  }
  if (typeof code === 'number' && Number.isFinite(code))
    return String(code)
  return undefined
}

/**
 * Formats an error or unknown value using only allowlisted diagnostic fields
 * (`name`, `statusCode` or `status`, `code`, `message`) and sanitizes the output.
 * Never serializes arbitrary object properties.
 */
export function formatClientErrorValue(value: unknown): string {
  if (value == null)
    return ''
  if (typeof value === 'string')
    return sanitizeClientDiagnosticText(value)
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint')
    return String(value)
  if (typeof value === 'symbol')
    return value.description ? `Symbol(${sanitizeClientDiagnosticText(value.description)})` : 'Symbol'
  if (typeof value !== 'object')
    return ''

  const record = value as Record<string, unknown>
  const name = readStringField(record, 'name') ?? (isErrorValue(value) ? 'Error' : undefined)
  const status = readStatusField(record)
  const code = readCodeField(record)
  const message = readStringField(record, 'message')

  const meta: string[] = []
  if (status !== undefined)
    meta.push(String(status))
  if (code !== undefined)
    meta.push(code)

  const head = name
    ? (meta.length ? `${name} (${meta.join(', ')})` : name)
    : (meta.length ? meta.join(' ') : '')

  const combined = head && message
    ? `${head}: ${message}`
    : (head || message || '')

  return sanitizeClientDiagnosticText(combined)
}

export function pushClientError(source: string, value: unknown) {
  const cleanSource = source.replace(/\s+/g, ' ').trim()
  if (!cleanSource)
    return
  const formatted = formatClientErrorValue(value)
  if (!formatted)
    return
  const line = `[${cleanSource}] ${formatted}`.slice(0, MAX_CLIENT_ERROR_LENGTH)
  // Skip consecutive duplicates so error loops do not flood the buffer.
  if (buffer.at(-1) === line)
    return
  buffer.push(line)
  if (buffer.length > MAX_CLIENT_ERRORS)
    buffer.shift()
}

export function getRecentClientErrors(): string[] {
  return [...buffer]
}

export function clearClientErrors() {
  buffer.length = 0
}
