import { afterEach, describe, expect, it } from 'vitest'
import { clearClientErrors, getRecentClientErrors, pushClientError } from './client-error-buffer'

afterEach(() => {
  clearClientErrors()
})

describe('client error buffer', () => {
  it('formats, normalizes whitespace, and truncates entries at 500 characters', () => {
    pushClientError('console', 'Line 1\n   Line 2\tLine 3')
    pushClientError('api', 'x'.repeat(600))
    const entries = getRecentClientErrors()
    expect(entries).toHaveLength(2)
    expect(entries[0]).toBe('[console] Line 1 Line 2 Line 3')
    expect(entries[1]).toHaveLength(500)
    expect(entries[1]?.startsWith('[api] ')).toBe(true)
  })

  it('skips consecutive duplicates while keeping non-consecutive repeats', () => {
    pushClientError('error', 'Network error')
    pushClientError('error', 'Network error')
    pushClientError('api', '500 /api/pro/sites')
    pushClientError('error', 'Network error')
    expect(getRecentClientErrors()).toEqual([
      '[error] Network error',
      '[api] 500 /api/pro/sites',
      '[error] Network error',
    ])
  })

  it('keeps only the latest 20 entries and returns a defensive copy', () => {
    for (let i = 1; i <= 25; i++)
      pushClientError('console', `err-${i}`)

    const snapshot = getRecentClientErrors()
    expect(snapshot).toHaveLength(20)
    expect(snapshot[0]).toBe('[console] err-6')
    expect(snapshot[19]).toBe('[console] err-25')

    snapshot.push('mutated')
    expect(getRecentClientErrors()).toHaveLength(20)
  })
})
