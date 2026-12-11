// Lightweight ring buffer of recent client-side errors, captured so bug
// reports can carry "what broke" context. Populated by the
// client-error-capture plugin and proFetch; read when the feedback drawer opens.

const MAX_ENTRIES = 20
const MAX_LEN = 500

const buffer: string[] = []

export function pushClientError(source: string, message: string) {
  const line = `[${source}] ${message}`.replace(/\s+/g, ' ').trim().slice(0, MAX_LEN)
  if (!line)
    return
  // Skip consecutive duplicates so error loops do not flood the buffer.
  if (buffer.at(-1) === line)
    return
  buffer.push(line)
  if (buffer.length > MAX_ENTRIES)
    buffer.shift()
}

export function getRecentClientErrors(): string[] {
  return [...buffer]
}

export function clearClientErrors() {
  buffer.length = 0
}
