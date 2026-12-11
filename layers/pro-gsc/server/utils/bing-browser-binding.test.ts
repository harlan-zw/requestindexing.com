import type { H3Event } from 'h3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { d1Database, migratedSqlite } from '../../../../tests/utils/pro-database'
import { saveBingBrowserBinding, startBingBrowserBinding, takeBingBrowserVerifier } from './bing-browser-binding'

let sqlite: ReturnType<typeof migratedSqlite>
let db: ReturnType<typeof d1Database>
const event = {} as H3Event

beforeEach(() => {
  sqlite = migratedSqlite()
  db = d1Database(sqlite)
  vi.stubGlobal('getUserSession', async () => ({ id: 'browser-one', user: { id: 1 } }))
})
afterEach(() => {
  sqlite.close()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function accepted(siteId = 's_site-1') {
  const pending = await startBingBrowserBinding(event, siteId)
  await saveBingBrowserBinding(db, pending)
  return pending
}

describe('server-side Bing consent', () => {
  it('gives the engine a challenge and consumes its verifier once', async () => {
    const pending = await accepted()
    const taken = await takeBingBrowserVerifier(event, pending.attempt, db)
    expect(taken?.siteId).toBe('s_site-1')
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(taken!.verifier))
    expect(Buffer.from(digest).toString('base64url')).toBe(pending.browserChallenge)
    expect(await takeBingBrowserVerifier(event, pending.attempt, db)).toBeNull()
  })

  it('preserves accepted consent when a replacement was not saved', async () => {
    const first = await accepted()
    await startBingBrowserBinding(event, 's_other')
    expect(await takeBingBrowserVerifier(event, first.attempt, db)).toMatchObject({ siteId: 's_site-1' })
  })

  it('consumes only once across concurrent requests with the same session snapshot', async () => {
    const pending = await accepted()
    const results = await Promise.all([
      takeBingBrowserVerifier(event, pending.attempt, db),
      takeBingBrowserVerifier(event, pending.attempt, db),
    ])
    expect(results.filter(Boolean)).toHaveLength(1)
  })

  it('preserves a newer start when an older confirm finishes late', async () => {
    const older = await accepted()
    const oldResponse = takeBingBrowserVerifier(event, older.attempt, db)
    const newer = await accepted('s_newer')
    await oldResponse
    expect(await takeBingBrowserVerifier(event, older.attempt, db)).toBeNull()
    expect(await takeBingBrowserVerifier(event, newer.attempt, db)).toMatchObject({ siteId: 's_newer' })
  })

  it('rejects a different browser even for the same user', async () => {
    const pending = await accepted()
    vi.stubGlobal('getUserSession', async () => ({ id: 'browser-two', user: { id: 1 } }))
    expect(await takeBingBrowserVerifier(event, pending.attempt, db)).toBeNull()
    vi.stubGlobal('getUserSession', async () => ({ id: 'browser-one', user: { id: 1 } }))
    expect(await takeBingBrowserVerifier(event, pending.attempt, db)).toMatchObject({ siteId: 's_site-1' })
  })

  it('expires pending consent', async () => {
    vi.useFakeTimers()
    const pending = await accepted()
    vi.advanceTimersByTime(11 * 60 * 1000)
    expect(await takeBingBrowserVerifier(event, pending.attempt, db)).toBeNull()
  })
})
