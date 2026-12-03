import { indexNowKeyV1Schema } from '@gscdump/contracts/v1/http'

/** Minimal Web Storage subset so draft persistence stays testable without a DOM. */
export interface DraftKeyStorage {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
  removeItem: (key: string) => void
}

const STORAGE_PREFIX = 'ri:indexnow:draft-key:'

function storageKey(siteId: string): string {
  return `${STORAGE_PREFIX}${siteId}`
}

/**
 * Resolve `window.localStorage` when available on the client.
 * Returns null on SSR or when browser privacy settings block storage access.
 */
export function resolveBrowserDraftKeyStorage(): DraftKeyStorage | null {
  if (typeof globalThis === 'undefined' || !('localStorage' in globalThis))
    return null
  try {
    return globalThis.localStorage
  }
  catch {
    // Private browsing or blocked third-party storage falls back to an in-memory draft key.
    return null
  }
}

/** Read and parse an unsaved IndexNow draft key for one Site, returning null if absent or invalid. */
export function readIndexNowDraftKey(siteId: string, storage: DraftKeyStorage | null): string | null {
  if (!siteId || !storage)
    return null
  try {
    const raw = storage.getItem(storageKey(siteId))
    if (!raw)
      return null
    const parsed = indexNowKeyV1Schema.safeParse(raw.trim())
    return parsed.success ? parsed.data : null
  }
  catch {
    // Unreadable browser storage is genuinely ignorable; caller falls back to generating a key.
    return null
  }
}

/** Persist a valid unsaved IndexNow draft key for one Site. Invalid values are ignored. */
export function writeIndexNowDraftKey(siteId: string, key: string, storage: DraftKeyStorage | null): void {
  if (!siteId || !storage)
    return
  const parsed = indexNowKeyV1Schema.safeParse(key.trim())
  if (!parsed.success)
    return
  try {
    storage.setItem(storageKey(siteId), parsed.data)
  }
  catch {
    // Quota-full or read-only browser storage is genuinely ignorable; the in-memory key still works.
  }
}

/** Remove the persisted unsaved IndexNow draft key for one Site. */
export function clearIndexNowDraftKey(siteId: string, storage: DraftKeyStorage | null): void {
  if (!siteId || !storage)
    return
  try {
    storage.removeItem(storageKey(siteId))
  }
  catch {
    // Blocked browser storage is genuinely ignorable when clearing a local draft.
  }
}

/**
 * Reuse an existing valid draft key for this Site, or generate and persist a fresh one.
 * Keeps the generated key filename stable across reloads until saved, verified, or regenerated.
 */
export function resolveIndexNowDraftKey(
  siteId: string,
  createKey: () => string,
  storage: DraftKeyStorage | null,
): string {
  const existing = readIndexNowDraftKey(siteId, storage)
  if (existing)
    return existing
  const generated = createKey()
  writeIndexNowDraftKey(siteId, generated, storage)
  return generated
}
