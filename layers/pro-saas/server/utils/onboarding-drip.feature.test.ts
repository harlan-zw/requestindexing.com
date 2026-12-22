// The onboarding drip end to end: enrolment, the scheduled sender, and the
// unsubscribe routes, over the committed migrations. the mailer is the one
// boundary faked here, as a `send` that records each message.
import type { DatabaseSync } from 'node:sqlite'
import type { EmailSendResult, OutgoingEmail } from '~~/layers/core/server/utils/email'
import type { ProDatabase } from '~~/tests/utils/pro-database'
import { createApp, createRouter, toWebHandler } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { migratedSqlite, proDatabase, seedSite, seedUser } from '~~/tests/utils/pro-database'
import unsubscribeGet from '../api/unsubscribe.get'
import unsubscribePost from '../api/unsubscribe.post'
import { enrolOnboardingDrip } from './drip-sequences'
import { processDueDrips } from './process-drips'

const SECRET = 'a-session-password-at-least-32-characters-long'
const BASE_URL = 'https://requestindexing.com'
const T0 = new Date('2026-10-01T00:00:00.000Z')
const HOUR_MS = 60 * 60 * 1000
const SUBJECTS = [
  'Why I built Request Indexing',
  'Send your pages to Bing',
  'Why a page is not indexed, and what to do',
]

let sqlite: DatabaseSync
let db: ProDatabase
let sent: OutgoingEmail[]

function hoursAfterOnboarding(hours: number): Date {
  return new Date(T0.getTime() + hours * HOUR_MS)
}

async function recordSend(message: OutgoingEmail): Promise<EmailSendResult> {
  sent.push(message)
  return { _tag: 'Sent' }
}

function run(now: Date, overrides: { onboardingDripEnabled?: boolean, send?: typeof recordSend, readProgress?: (userId: number) => Promise<{ progress: 'google-missing' | 'site-missing' | 'evidence-missing' | 'ready' | 'unavailable', resumePage: boolean }> } = {}) {
  return processDueDrips({ db, now, onboardingDripEnabled: true, send: recordSend, readProgress: async () => ({ progress: 'ready', resumePage: false }), readPropertyPresence: async () => ({ _tag: 'HasProperty' }), readRegisteredSite: () => Promise.reject(new Error('not read for onboarded')), readIndexingDiagnostics: () => Promise.reject(new Error('not read for onboarded')), baseUrl: BASE_URL, secret: SECRET, ...overrides })
}

function enrol(now = T0, onboardingDripEnabled = true) {
  return enrolOnboardingDrip({ db, onboardingDripEnabled, now }, 1)
}

function dripRows() {
  return sqlite.prepare('SELECT step_index AS stepIndex, status FROM drip_emails').all()
}

function optoutRows() {
  return sqlite.prepare('SELECT recipient_key AS recipientKey, category, source FROM notification_optouts').all()
}

function unsubscribeUrlOf(message: OutgoingEmail): string {
  return message.headers!['List-Unsubscribe']!.slice(1, -1)
}

async function request(method: 'GET' | 'POST', url: string) {
  const router = createRouter()
    .get('/api/unsubscribe', unsubscribeGet)
    .post('/api/unsubscribe', unsubscribePost)
  const response = await toWebHandler(createApp().use(router))(new Request(url, {
    method,
    // The body a mail provider sends with an RFC 8058 one-click request.
    ...(method === 'POST' ? { body: 'List-Unsubscribe=One-Click', headers: { 'content-type': 'application/x-www-form-urlencoded' } } : {}),
  }))
  return { status: response.status, body: await response.text() }
}

beforeEach(() => {
  sqlite = migratedSqlite()
  db = proDatabase(sqlite)
  seedUser(sqlite, 1, 'Ada@example.test')
  seedSite(sqlite, { id: 'site-1', teamId: 1, ownerId: 1, domain: 'alpha.example', gscdumpSiteId: 'gsc_1' })
  sqlite.prepare('UPDATE users SET name = ? WHERE user_id = 1').run('Ada Lovelace')
  sent = []
  vi.stubGlobal('useDrizzle', () => db)
  vi.stubGlobal('useRuntimeConfig', () => ({ serviceSigningSecret: SECRET }))
})

describe('enrolment', () => {
  it('puts a user who finished onboarding on the first step, due an hour later', async () => {
    expect(await enrol()).toEqual({ _tag: 'Enrolled', nextSendAt: hoursAfterOnboarding(1) })
  })

  it('never restarts a sequence, so the welcome email sends once', async () => {
    await enrol()
    await run(hoursAfterOnboarding(1))

    expect(await enrol(hoursAfterOnboarding(2))).toEqual({ _tag: 'AlreadyEnrolled' })
    await run(hoursAfterOnboarding(2))
    expect(sent.map(message => message.subject)).toEqual([SUBJECTS[0]])
  })

  it('enrols nobody while NUXT_ONBOARDING_DRIP_ENABLED is false', async () => {
    expect(await enrol(T0, false)).toEqual({ _tag: 'Held' })
    expect(dripRows()).toEqual([])
  })
})

describe('sending', () => {
  it('sends one step once when scheduled runs overlap', async () => {
    await enrol()
    await Promise.all([run(hoursAfterOnboarding(1)), run(hoursAfterOnboarding(1))])
    expect(sent.map(message => message.subject)).toEqual([SUBJECTS[0]])
    expect(dripRows()).toEqual([{ stepIndex: 1, status: 'active' }])
  })

  it('retries an interrupted claim only after its lease expires', async () => {
    await enrol()
    sqlite.prepare('UPDATE drip_emails SET next_send_at = ?').run(Math.floor(hoursAfterOnboarding(1.5).getTime() / 1000))
    await run(hoursAfterOnboarding(1.2))
    expect(sent).toEqual([])
    await run(hoursAfterOnboarding(1.6))
    expect(sent.map(message => message.subject)).toEqual([SUBJECTS[0]])
  })

  it('keeps cancellation authoritative when the recipient opts out during delivery', async () => {
    await enrol()
    await run(hoursAfterOnboarding(1), { send: async (message) => {
      await request('POST', unsubscribeUrlOf(message))
      return recordSend(message)
    } })
    await run(hoursAfterOnboarding(1 + 72))
    expect(sent.map(message => message.subject)).toEqual([SUBJECTS[0]])
    expect(dripRows()).toEqual([{ stepIndex: 1, status: 'cancelled' }])
  })

  it('sends each step once it is due: 1 hour, then 3 days, then 7 days later', async () => {
    await enrol()

    await run(hoursAfterOnboarding(0.5))
    expect(sent).toEqual([])

    await run(hoursAfterOnboarding(1))
    await run(hoursAfterOnboarding(1 + 71))
    expect(sent.map(message => message.subject)).toEqual(SUBJECTS.slice(0, 1))

    await run(hoursAfterOnboarding(1 + 72))
    await run(hoursAfterOnboarding(1 + 72 + 167))
    expect(sent.map(message => message.subject)).toEqual(SUBJECTS.slice(0, 2))

    await run(hoursAfterOnboarding(1 + 72 + 168))
    await run(hoursAfterOnboarding(2000))
    expect(sent.map(message => message.subject)).toEqual(SUBJECTS)
    expect(sent[2]!.textBody).toContain('- A signal tells Google to skip the URL. If this URL should appear separately in search, check for an unintended noindex tag or canonical pointing elsewhere.')
    expect(dripRows()).toEqual([{ stepIndex: 2, status: 'completed' }])
  })

  it('greets the person and carries the same unsubscribe link in the footer and the header', async () => {
    await enrol()
    await run(hoursAfterOnboarding(1))

    const [message] = sent
    expect(message!.to).toBe('Ada@example.test')
    expect(message!.textBody.startsWith('Hi Ada,\n')).toBe(true)
    expect(message!.headers!['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click')
    expect(message!.textBody).toContain(`Unsubscribe: ${unsubscribeUrlOf(message!)}\n`)
  })

  it('holds every send while NUXT_ONBOARDING_DRIP_ENABLED is false, then sends once it opens', async () => {
    await enrol()

    expect(await run(hoursAfterOnboarding(1), { onboardingDripEnabled: false })).toEqual({ _tag: 'Held' })
    expect(sent).toEqual([])

    await run(hoursAfterOnboarding(2))
    expect(sent.map(message => message.subject)).toEqual([SUBJECTS[0]])
  })

  it('sends a step again on the next run after the mailer fails', async () => {
    await enrol()
    const failing = async () => {
      throw new Error('Email Service is down')
    }

    const failed = await run(hoursAfterOnboarding(1), { send: failing })
    await run(hoursAfterOnboarding(1.2))

    expect(failed).toMatchObject({ _tag: 'Ran', report: { failed: 1, sent: 0 } })
    expect(sent.map(message => message.subject)).toEqual([SUBJECTS[0]])
  })

  it('cancels a step that is more than 7 days overdue instead of sending it', async () => {
    await enrol()

    await run(hoursAfterOnboarding(1 + 7 * 24 + 1))

    expect(sent).toEqual([])
    expect(dripRows()).toEqual([{ stepIndex: 0, status: 'cancelled' }])
  })
})

describe('waiting for setup', () => {
  type Progress = 'google-missing' | 'site-missing' | 'evidence-missing' | 'ready' | 'unavailable'

  function progressRun(now: Date, progress: Progress) {
    return run(now, { readProgress: async () => ({ progress, resumePage: false }) })
  }

  async function runDaily(fromHours: number, days: number, progress: Progress) {
    for (let day = 0; day < days; day++)
      await progressRun(hoursAfterOnboarding(fromHours + day * 24), progress)
  }

  it('ends the sequence after the welcome email when the account never connects a Site', async () => {
    await enrol()
    await progressRun(hoursAfterOnboarding(1), 'site-missing')

    await runDaily(2, 60, 'site-missing')

    expect(sent.map(message => message.subject)).toEqual([SUBJECTS[0]])
    expect(dripRows()).toEqual([{ stepIndex: 2, status: 'completed' }])
  })

  it('sends a waiting step once the account is ready within 7 days', async () => {
    await enrol()
    await progressRun(hoursAfterOnboarding(1), 'ready')
    await runDaily(1 + 72, 3, 'site-missing')

    await progressRun(hoursAfterOnboarding(1 + 72 + 3 * 24), 'ready')

    expect(sent.map(message => message.subject)).toEqual(SUBJECTS.slice(0, 2))
    expect(dripRows()).toEqual([{ stepIndex: 2, status: 'active' }])
  })

  it('skips a step still waiting after 7 days and checks the next step once it is due', async () => {
    await enrol()
    await progressRun(hoursAfterOnboarding(1), 'ready')
    await runDaily(1 + 72, 8, 'site-missing')
    expect(dripRows()).toEqual([{ stepIndex: 2, status: 'active' }])

    await runDaily(1 + 72 + 8 * 24, 7, 'ready')

    expect(sent.map(message => message.subject)).toEqual([SUBJECTS[0], SUBJECTS[2]])
    expect(dripRows()).toEqual([{ stepIndex: 2, status: 'completed' }])
  })

  it('ends the sequence when the progress read keeps failing', async () => {
    await enrol()

    await runDaily(1, 60, 'unavailable')

    expect(sent).toEqual([])
    expect(dripRows()).toEqual([{ stepIndex: 2, status: 'completed' }])
  })
})

describe('zero-site accounts', () => {
  it('holds every onboarded drip step while the account has 0 active sites, and expires cleanly without sending', async () => {
    sqlite.prepare('DELETE FROM sites').run()
    await enrol()
    const readProgress = vi.fn(async () => ({ progress: 'ready' as const, resumePage: false }))

    for (let day = 0; day < 30; day++)
      await run(hoursAfterOnboarding(1 + day * 24), { readProgress })

    expect(sent).toEqual([])
    expect(readProgress).not.toHaveBeenCalled()
    expect(dripRows()).toEqual([{ stepIndex: 2, status: 'completed' }])
  })

  it('ignores inactive sites and sends once an active site is connected within the 7 day window', async () => {
    sqlite.prepare('UPDATE sites SET active = 0').run()
    await enrol()

    const held = await run(hoursAfterOnboarding(1))
    expect(held).toMatchObject({ _tag: 'Ran', report: { sent: 0, waiting: 1 } })
    expect(sent).toEqual([])

    sqlite.prepare('UPDATE sites SET active = 1').run()
    await run(hoursAfterOnboarding(1 + 24))
    expect(sent.map(message => message.subject)).toEqual([SUBJECTS[0]])
  })
})

describe('unsubscribe', () => {
  it('stops every later step after a one-click unsubscribe', async () => {
    await enrol()
    await run(hoursAfterOnboarding(1))

    const response = await request('POST', unsubscribeUrlOf(sent[0]!))
    await run(hoursAfterOnboarding(1 + 72))
    await run(hoursAfterOnboarding(1 + 72 + 168))

    expect(response).toEqual({ status: 200, body: '' })
    expect(sent.map(message => message.subject)).toEqual([SUBJECTS[0]])
    expect(dripRows()).toEqual([{ stepIndex: 1, status: 'cancelled' }])
    expect(optoutRows()).toEqual([{ recipientKey: 'ada@example.test', category: 'lifecycle', source: 'list-unsubscribe' }])
  })

  it('asks before it changes anything when the footer link opens in a browser', async () => {
    await enrol()
    await run(hoursAfterOnboarding(1))
    const url = new URL(unsubscribeUrlOf(sent[0]!))

    const page = await request('GET', url.href)
    expect(page.status).toBe(200)
    expect(page.body).toContain('Unsubscribe from product updates?')
    expect(optoutRows()).toEqual([])

    url.searchParams.set('browser', '1')
    const done = await request('POST', url.href)
    expect(done.body).toContain('You are unsubscribed')
    expect(optoutRows()).toEqual([{ recipientKey: 'ada@example.test', category: 'lifecycle', source: 'link' }])
  })

  it('sends the later steps again after an undo', async () => {
    await enrol()
    await run(hoursAfterOnboarding(1))
    const url = new URL(unsubscribeUrlOf(sent[0]!))

    await request('POST', url.href)
    url.searchParams.set('action', 'undo')
    await request('POST', url.href)
    await run(hoursAfterOnboarding(1 + 72))

    expect(optoutRows()).toEqual([])
    expect(sent.map(message => message.subject)).toEqual(SUBJECTS.slice(0, 2))
  })

  it('changes nothing for a token this app did not sign', async () => {
    const forged = `${BASE_URL}/api/unsubscribe?token=v1.eyJlIjoiYWRhQGV4YW1wbGUudGVzdCJ9.c2lnbmF0dXJl`

    expect(await request('POST', forged)).toEqual({ status: 200, body: '' })
    expect((await request('GET', forged)).status).toBe(400)
    expect(optoutRows()).toEqual([])
  })
})
