// The first-verdicts email end to end: enrolment on a Site's first
// `site.indexing.ready`, the scheduled sender, and how it shares a day with
// the `onboarded` welcome, over the committed migrations. The mailer and
// gscdump are the faked boundaries: `send` records each message, and the
// diagnostics read answers from the variables below.
import type { DatabaseSync } from 'node:sqlite'
import type { EmailSendResult, OutgoingEmail } from '~~/layers/core/server/utils/email'
import type { ProDatabase } from '~~/tests/utils/pro-database'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { migratedSqlite, proDatabase, seedSite, seedUser } from '~~/tests/utils/pro-database'
import { enrolFirstVerdictsDrip, enrolOnboardingDrip } from './drip-sequences'
import { optOut } from './email-optouts'
import { processDueDrips } from './process-drips'

const SECRET = 'a-session-password-at-least-32-characters-long'
const BASE_URL = 'https://requestindexing.com'
const EMAIL = 'owner@agency-example.com'
const T0 = new Date('2026-12-01T00:00:00.000Z')
const HOUR_MS = 60 * 60 * 1000
const SUBJECT = 'Google\'s first verdicts for studio-example.de'
const WELCOME_SUBJECT = 'Why I built Request Indexing'
const SITE_INDEXING_URL = 'https://requestindexing.com/pro/dashboard/sites/s_site-1/indexing'

interface Diagnostics {
  summary: { totalUrls: number, indexed: number, indexedPercent: number }
  issues: Array<{ type: string, label: string, severity: 'error' | 'warning' | 'info', count: number, description: string, fix: string }>
  meta: { siteUrl: string }
}

let sqlite: DatabaseSync
let db: ProDatabase
let sent: Array<{ at: Date, message: OutgoingEmail }>
// What gscdump answers for the Site's saved URL Inspection results.
let diagnostics: Diagnostics
let diagnosticsFails: boolean
let diagnosticsReads: string[]
// gscdump's registration for the Site, read before the diagnostics.
let registeredUrl: string
let registrationFails: boolean
// What the onboarding follow-up read says about the welcome's account.
let followUp: 'ready' | 'unavailable'

function issue(type: string, count: number) {
  return { type, label: type, severity: 'warning' as const, count, description: '', fix: '' }
}

function hoursAfter(hours: number): Date {
  return new Date(T0.getTime() + hours * HOUR_MS)
}

function run(now: Date) {
  return processDueDrips({
    db,
    now,
    onboardingDripEnabled: true,
    send: async (message: OutgoingEmail): Promise<EmailSendResult> => {
      sent.push({ at: now, message })
      return { _tag: 'Sent' }
    },
    readProgress: async () => ({ progress: followUp, resumePage: false }),
    readPropertyPresence: async () => ({ _tag: 'HasProperty' }),
    readRegisteredSite: async (gscdumpSiteId) => {
      if (registrationFails)
        throw new Error('gscdump identity timed out')
      return { identity: { siteId: gscdumpSiteId, requestedUrl: registeredUrl, userId: 'gscdump-user-1', teamId: 'gscdump-team-1' } }
    },
    readIndexingDiagnostics: async (gscdumpSiteId) => {
      diagnosticsReads.push(gscdumpSiteId)
      if (diagnosticsFails)
        throw new Error('gscdump diagnostics timed out')
      return diagnostics as never
    },
    baseUrl: BASE_URL,
    secret: SECRET,
  })
}

async function runEvery10Minutes(fromHours: number, toHours: number) {
  for (let minutes = fromHours * 60; minutes <= toHours * 60; minutes += 10)
    await run(hoursAfter(minutes / 60))
}

function firstReady(now = T0, siteId = 'site-1', onboardingDripEnabled = true) {
  return enrolFirstVerdictsDrip({ db, onboardingDripEnabled, now }, { userId: 1, siteId })
}

function connectSite(id = 'site-1', domain = 'studio-example.de', createdAt = '2026-12-01 00:00:00') {
  seedSite(sqlite, { id, teamId: 1, ownerId: 1, domain, gscdumpSiteId: `gsc_${id}` })
  sqlite.prepare('UPDATE sites SET created_at = ? WHERE id = ?').run(createdAt, id)
}

function chooseAgent(agent: string, at = T0.getTime()) {
  sqlite.prepare('INSERT INTO pro_events (user_id, type, payload, created_at) VALUES (1, ?, ?, ?)')
    .run('agent_setup_selected', JSON.stringify({ agent }), at)
}

function skipAgentSetup(at = T0.getTime()) {
  sqlite.prepare('INSERT INTO pro_events (user_id, type, payload, created_at) VALUES (1, ?, NULL, ?)')
    .run('agent_setup_skipped', at)
}

function subjects() {
  return sent.map(({ message }) => message.subject)
}

function verdictRows() {
  return sqlite.prepare('SELECT sequence, step_index AS stepIndex, status FROM drip_emails WHERE sequence LIKE ? ORDER BY sequence').all('first-verdicts:%')
}

beforeEach(() => {
  sqlite = migratedSqlite()
  db = proDatabase(sqlite)
  seedUser(sqlite, 1, EMAIL)
  sqlite.prepare('UPDATE users SET name = ?, gscdump_user_id = ?, gscdump_api_key = ? WHERE user_id = 1').run('Owner Example', 'gscdump-user-1', 'test-key')
  connectSite()
  sent = []
  diagnostics = {
    summary: { totalUrls: 10, indexed: 6, indexedPercent: 60 },
    issues: [issue('unknown_to_google', 3), issue('crawled_not_indexed', 1), issue('stale_crawl', 9)],
    meta: { siteUrl: 'sc-domain:studio-example.de' },
  }
  diagnosticsFails = false
  diagnosticsReads = []
  followUp = 'ready'
  registeredUrl = 'https://studio-example.de/'
  registrationFails = false
  vi.stubGlobal('useDrizzle', () => db)
})

describe('enrolment on the first site.indexing.ready', () => {
  it('enrols the Site, due at once', async () => {
    expect(await firstReady()).toEqual({ _tag: 'Enrolled', nextSendAt: T0 })
    expect(verdictRows()).toEqual([{ sequence: 'first-verdicts:site-1', stepIndex: 0, status: 'active' }])
  })

  it('does not enrol a Site connected more than 7 days ago, so old Sites get no email after deploy', async () => {
    connectSite('site-old', 'old-example.de', '2026-11-01 00:00:00')
    expect(await firstReady(T0, 'site-old')).toEqual({ _tag: 'NotNewSite' })
    expect(verdictRows()).toEqual([])
  })

  it('does not enrol a user outside the Site\'s Team', async () => {
    seedUser(sqlite, 2, 'other@agency-example.com')
    connectSite('site-other', 'other-example.de')
    sqlite.prepare('UPDATE sites SET team_id = 2 WHERE id = ?').run('site-other')

    expect(await firstReady(T0, 'site-other')).toEqual({ _tag: 'NoTeamAccess' })
    expect(verdictRows()).toEqual([])
  })

  it('enrols nobody while NUXT_ONBOARDING_DRIP_ENABLED is false', async () => {
    expect(await firstReady(T0, 'site-1', false)).toEqual({ _tag: 'Held' })
    expect(verdictRows()).toEqual([])
  })
})

describe('sending', () => {
  it('sends one email with Google\'s saved verdicts, the top reason in plain words, and one Indexing link', async () => {
    await firstReady()

    const result = await run(T0)

    expect(result).toMatchObject({ _tag: 'Ran', report: { sent: 1 } })
    expect(diagnosticsReads).toEqual(['gsc_site-1'])
    const [{ message }] = sent as [{ message: OutgoingEmail }]
    expect(message.to).toBe(EMAIL)
    expect(message.subject).toBe(SUBJECT)
    expect(message.textBody.startsWith('Hi Owner,\n')).toBe(true)
    expect(message.textBody).toContain('Indexed: 6 of 10 inspected URLs.')
    expect(message.textBody).toContain('The most common reason, for 3 URLs: Google does not know the URL.')
    expect(message.textBody).toContain('The fix I try first: Add it to your sitemap. Link to it from a page Google already indexed.')
    expect(message.textBody.split(BASE_URL).length - 1).toBe(2) // the Indexing link, and the unsubscribe link
    expect(message.textBody).toContain(`${SITE_INDEXING_URL}\n`)
    expect(message.textBody).not.toMatch(/unknown_to_google|crawled_not_indexed|stale_crawl/)
    expect(message.headers!['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click')
    expect(verdictRows()).toEqual([{ sequence: 'first-verdicts:site-1', stepIndex: 0, status: 'completed' }])
  })

  it('sends once when gscdump repeats site.indexing.ready', async () => {
    await firstReady()
    await run(T0)

    expect(await firstReady(hoursAfter(24))).toEqual({ _tag: 'AlreadyEnrolled' })
    await runEvery10Minutes(24, 30)

    expect(subjects()).toEqual([SUBJECT])
  })

  it('sends nothing when the diagnostics read fails, and tries again on the next run with the numbers it reads then', async () => {
    await firstReady()
    diagnosticsFails = true

    const failed = await run(T0)
    expect(failed).toMatchObject({ _tag: 'Ran', report: { sent: 0, waiting: 1 } })
    expect(sent).toEqual([])
    expect(verdictRows()).toEqual([{ sequence: 'first-verdicts:site-1', stepIndex: 0, status: 'active' }])

    diagnosticsFails = false
    diagnostics.summary = { totalUrls: 12, indexed: 7, indexedPercent: 58 }
    await run(hoursAfter(1 / 6))

    expect(subjects()).toEqual([SUBJECT])
    expect(sent[0]!.message.textBody).toContain('Indexed: 7 of 12 inspected URLs.')
  })

  it('waits while gscdump reports no inspected URL, then ends unsent after 7 days', async () => {
    diagnostics.summary = { totalUrls: 0, indexed: 0, indexedPercent: 0 }
    diagnostics.issues = []
    await firstReady()

    for (let day = 0; day <= 8; day++)
      await run(hoursAfter(day * 24))

    expect(sent).toEqual([])
    expect(verdictRows()).toEqual([{ sequence: 'first-verdicts:site-1', stepIndex: 0, status: 'completed' }])
  })

  it('leaves out the reason when every inspected URL is indexed', async () => {
    diagnostics.summary = { totalUrls: 4, indexed: 4, indexedPercent: 100 }
    diagnostics.issues = [issue('stale_crawl', 4)]
    await firstReady()

    await run(T0)

    expect(sent[0]!.message.textBody).toContain('Indexed: 4 of 4 inspected URLs.')
    expect(sent[0]!.message.textBody).not.toContain('most common reason')
    expect(sent[0]!.message.textBody).not.toContain('The fix I try first')
  })

  it('never counts a canonical mismatch as a reason, and never names more URLs than are not indexed', async () => {
    diagnostics.summary = { totalUrls: 10, indexed: 8, indexedPercent: 80 }
    diagnostics.issues = [issue('canonical_mismatch', 9), issue('discovered_not_indexed', 5)]
    await firstReady()

    await run(T0)

    expect(sent[0]!.message.textBody).toContain('The most common reason, for 2 URLs: Google knows the URL but has not crawled it.')
  })

  it('asks whether the URL should appear separately before it questions noindex or the canonical', async () => {
    diagnostics.issues = [issue('noindex', 4)]
    await firstReady()

    await run(T0)

    expect(sent[0]!.message.textBody).toContain('The most common reason, for 4 URLs: A signal tells Google to skip the URL.')
    expect(sent[0]!.message.textBody).toContain('The fix I try first: If this URL should appear separately in search, check for an unintended noindex tag or canonical pointing elsewhere.')
  })

  it('ends without sending when the owner left the Site\'s Team', async () => {
    await firstReady()
    seedUser(sqlite, 2, 'other@agency-example.com')
    sqlite.prepare('UPDATE sites SET team_id = 2').run()

    await run(T0)

    expect(sent).toEqual([])
    expect(diagnosticsReads).toEqual([])
    expect(verdictRows()).toEqual([{ sequence: 'first-verdicts:site-1', stepIndex: 0, status: 'completed' }])
  })

  it('ends without reading verdicts when gscdump registered the Site for another host', async () => {
    registeredUrl = 'https://other-example.de/'
    await firstReady()

    await run(T0)

    expect(sent).toEqual([])
    expect(diagnosticsReads).toEqual([])
    expect(verdictRows()).toEqual([{ sequence: 'first-verdicts:site-1', stepIndex: 0, status: 'completed' }])
  })

  it('tries again on the next run when gscdump cannot confirm the Site', async () => {
    registrationFails = true
    await firstReady()

    await run(T0)
    expect(sent).toEqual([])
    expect(diagnosticsReads).toEqual([])

    registrationFails = false
    await run(hoursAfter(1 / 6))
    expect(subjects()).toEqual([SUBJECT])
  })

  it('names the host when the Site row has no domain', async () => {
    sqlite.prepare('UPDATE sites SET domain = NULL, gscdump_site_url = ?, property = ?').run('sc-domain:studio-example.de', 'sc-domain:studio-example.de')
    await firstReady()

    await run(T0)

    expect(subjects()).toEqual([SUBJECT])
    expect(sent[0]!.message.textBody).not.toContain('sc-domain:')
  })

  it('ends without sending when the Site was removed before the email was due', async () => {
    await firstReady()
    sqlite.prepare('UPDATE sites SET active = 0').run()

    await run(T0)

    expect(sent).toEqual([])
    expect(verdictRows()).toEqual([{ sequence: 'first-verdicts:site-1', stepIndex: 0, status: 'completed' }])
  })

  it('cancels the email for an address that unsubscribed from product updates', async () => {
    await optOut(db, { email: EMAIL, category: 'lifecycle', source: 'link', now: T0 })
    await firstReady()

    await run(T0)

    expect(sent).toEqual([])
    expect(diagnosticsReads).toEqual([])
    expect(verdictRows()).toEqual([{ sequence: 'first-verdicts:site-1', stepIndex: 0, status: 'cancelled' }])
  })

  it('sends one email when two Sites become ready the same day, and drops the second', async () => {
    connectSite('site-2', 'shop-example.de')
    await firstReady()
    await firstReady(hoursAfter(2), 'site-2')

    await runEvery10Minutes(0, 48)

    expect(subjects()).toEqual([SUBJECT])
    expect(verdictRows()).toEqual([
      { sequence: 'first-verdicts:site-1', stepIndex: 0, status: 'completed' },
      { sequence: 'first-verdicts:site-2', stepIndex: 0, status: 'completed' },
    ])
  })
})

describe('the chat app chosen in Agent setup', () => {
  const agentLine = (name: string) => `If ${name} is connected, ask it about the verdict for any URL on studio-example.de.`

  it.each([
    ['claude', 'Claude'],
    ['chatgpt', 'ChatGPT'],
    ['gemini', 'Gemini'],
  ])('names %s', async (agent, name) => {
    chooseAgent(agent)
    await firstReady()

    await run(T0)

    expect(sent[0]!.message.textBody).toContain(agentLine(name))
  })

  it.each([
    ['no Agent setup choice', () => {}],
    ['a coding agent', () => chooseAgent('coding-agent')],
    ['Skip agent setup after a choice', () => {
      chooseAgent('chatgpt', T0.getTime() - 2000)
      skipAgentSetup(T0.getTime() - 1000)
    }],
  ])('leaves out the agent line after %s', async (_, record) => {
    record()
    await firstReady()

    await run(T0)

    expect(sent[0]!.message.textBody).not.toContain('is connected, ask it')
  })
})

describe('sharing a day with the onboarded welcome', () => {
  it('sends the welcome first and the first verdicts 24 hours later', async () => {
    await enrolOnboardingDrip({ db, onboardingDripEnabled: true, now: T0 }, 1)
    await firstReady(hoursAfter(0.5))

    await runEvery10Minutes(0, 30)

    expect(subjects()).toEqual([WELCOME_SUBJECT, SUBJECT])
    const [welcome, verdicts] = sent
    expect(verdicts!.at.getTime() - welcome!.at.getTime()).toBeGreaterThanOrEqual(24 * HOUR_MS)
  })

  it('holds the welcome 24 hours when the first verdicts went out first', async () => {
    await firstReady()
    await run(T0)
    await enrolOnboardingDrip({ db, onboardingDripEnabled: true, now: hoursAfter(0.5) }, 1)

    await runEvery10Minutes(1, 30)

    expect(subjects()).toEqual([SUBJECT, WELCOME_SUBJECT])
    const [verdicts, welcome] = sent
    expect(welcome!.at.getTime() - verdicts!.at.getTime()).toBeGreaterThanOrEqual(24 * HOUR_MS)
  })

  it('stops waiting for a welcome that is still waiting on setup a day later', async () => {
    followUp = 'unavailable'
    await enrolOnboardingDrip({ db, onboardingDripEnabled: true, now: T0 }, 1)
    await firstReady(hoursAfter(0.5))

    await runEvery10Minutes(0, 30)

    expect(subjects()).toEqual([SUBJECT])
    expect(sent[0]!.at.getTime()).toBe(hoursAfter(25).getTime())
  })
})
