import type { DraftKeyStorage } from './indexnow-draft-key'
import { describe, expect, it, vi } from 'vitest'
import {
  clearIndexNowDraftKey,
  readIndexNowDraftKey,
  resolveIndexNowDraftKey,
  writeIndexNowDraftKey,
} from './indexnow-draft-key'

function memoryStorage(initial: Record<string, string> = {}): DraftKeyStorage {
  const store = new Map(Object.entries(initial))
  return {
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => { store.set(key, value) },
    removeItem: (key) => { store.delete(key) },
  }
}

describe('indexNow draft key storage', () => {
  it('reuses the persisted key for the same Site instead of rotating on revisit', () => {
    const storage = memoryStorage()
    const createKey = vi.fn(() => 'aaaa1111bbbb2222cccc3333dddd4444')

    const first = resolveIndexNowDraftKey('site-1', createKey, storage)
    const second = resolveIndexNowDraftKey('site-1', () => '99998888777766665555444433332222', storage)

    expect(first).toBe('aaaa1111bbbb2222cccc3333dddd4444')
    expect(second).toBe(first)
    expect(createKey).toHaveBeenCalledOnce()
  })

  it('isolates draft keys per Site and clears cleanly on save or disconnect', () => {
    const storage = memoryStorage()

    const siteA = resolveIndexNowDraftKey('site-a', () => '11111111222222223333333344444444', storage)
    const siteB = resolveIndexNowDraftKey('site-b', () => 'aaaaaaaabbbbbbbbccccccccdddddddd', storage)

    expect(siteA).not.toBe(siteB)
    expect(readIndexNowDraftKey('site-a', storage)).toBe(siteA)
    expect(readIndexNowDraftKey('site-b', storage)).toBe(siteB)

    clearIndexNowDraftKey('site-a', storage)
    expect(readIndexNowDraftKey('site-a', storage)).toBeNull()
    expect(readIndexNowDraftKey('site-b', storage)).toBe(siteB)
  })

  it('replaces corrupted or invalid stored values with a fresh key', () => {
    const storage = memoryStorage({ 'ri:indexnow:draft-key:site-1': 'bad' })

    expect(readIndexNowDraftKey('site-1', storage)).toBeNull()
    const fresh = resolveIndexNowDraftKey('site-1', () => '1234567890abcdef1234567890abcdef', storage)
    expect(fresh).toBe('1234567890abcdef1234567890abcdef')
    expect(readIndexNowDraftKey('site-1', storage)).toBe(fresh)
  })

  it('ignores invalid keys on write and keeps existing valid drafts intact', () => {
    const storage = memoryStorage()
    writeIndexNowDraftKey('site-1', '1234567890abcdef1234567890abcdef', storage)
    writeIndexNowDraftKey('site-1', 'short', storage)

    expect(readIndexNowDraftKey('site-1', storage)).toBe('1234567890abcdef1234567890abcdef')
  })

  it('falls back to a generated key when storage is unavailable or throws', () => {
    const broken: DraftKeyStorage = {
      getItem: () => { throw new Error('SecurityError') },
      setItem: () => { throw new Error('QuotaExceededError') },
      removeItem: () => { throw new Error('SecurityError') },
    }

    expect(resolveIndexNowDraftKey('site-1', () => 'abcdef1234567890abcdef1234567890', null)).toBe('abcdef1234567890abcdef1234567890')
    expect(resolveIndexNowDraftKey('site-1', () => 'abcdef1234567890abcdef1234567890', broken)).toBe('abcdef1234567890abcdef1234567890')
    expect(readIndexNowDraftKey('site-1', broken)).toBeNull()
    expect(() => clearIndexNowDraftKey('site-1', broken)).not.toThrow()
  })
})
