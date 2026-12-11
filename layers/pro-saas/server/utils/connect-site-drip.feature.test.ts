// The connect-a-Site email end to end: enrolment on a Google connect, the
// scheduled sender, and how it shares a day with the `onboarded` welcome,
// over the committed migrations. The mailer and gscdump are the faked
// boundaries: `send` records each message, and the gscdump reads answer from
// the variables below.
import type { DatabaseSync } from 'node:sqlite'
import type { EmailSendResult, OutgoingEmail } from '~~/layers/core/server/utils/email'
import type { ProDatabase } from '~~/tests/utils/pro-database'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { migratedSqlite, proDatabase, seedSite, seedUser } from '~~/tests/utils/pro-database'
import { readSearchConsolePropertyPresence } from '#layers/pro-gsc/server/utils/search-console-properties'
import { enrolConnectSiteDrip, enrolOnboardingDrip } from './drip-sequences'
import { optOut } from './email-optouts'
import { processDueDrips } from './process-drips'

const SECRET = 'a-session-password-at-least-32-characters-long'
const BASE_URL = 'https://requestindexing.com'
const EMAIL = 'owner@agency-example.com'
const T0 = new Date('2026-12-01T00:00:00.000Z')
const HOUR_MS = 60 * 60 * 1000
const CONNECT_SITE_URL = 'https://requestindexing.com/pro/dashboard/sites/connect'
const HAS_PROPERTY_SUBJECT = 'Connect your first Site'
const NO_PROPERTY_SUBJECT = 'Your Google account has no Search Console property'
const WELCOME_SUBJECT = 'Why I built Request Indexing'

let sqlite: DatabaseSync
let db: ProDatabase
let sent: Array<{ at: Date, message: OutgoingEmail }>
// What gscdump answers for the connected Google account.
let accountStatus: string
let properties: Array<{ siteUrl: string, permissionLevel: string }>
let lifecycleFails: boolean
let propertyListFails: boolean

function hoursAfterConnect(hours: number): Date {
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
    readProgress: async () => ({ progress: 'ready', resumePage: false }),
    readPropertyPresence: connection => readSearchConsolePropertyPresence(connection, {
      readLifecycle: async () => {
        if (lifecycleFails)
          throw new Error('gscdump lifecycle timed out')
        return { account: { status: accountStatus } }
      },
      createReader: () => ({
        getAvailableSites: async () => {
          if (propertyListFails)
            throw new Error('gscdump available sites timed out')
          return { sites: properties as never }
        },
      }),
    }),
    readRegisteredSite: async () => {
      throw new Error('not read for connect-site')
    },
    readIndexingDiagnostics: async () => {
      throw new Error('not read for connect-site')
    },
    baseUrl: BASE_URL,
    secret: SECRET,
  })
}

async function runHourly(fromHours: number, toHours: number) {
  for (let hours = fromHours; hours <= toHours; hours++)
    await run(hoursAfterConnect(hours))
}

function connectGoogle(now = T0, onboardingDripEnabled = true) {
  return enrolConnectSiteDrip({ db, onboardingDripEnabled, now }, 1)
}

function connectSite() {
  seedSite(sqlite, { id: 'site-1', teamId: 1, ownerId: 1, domain: 'studio-example.de', gscdumpSiteId: 'gsc_1' })
}

function subjects() {
  return sent.map(({ message }) => message.subject)
}

function connectSiteRow() {
  return sqlite.prepare('SELECT step_index AS stepIndex, status FROM drip_emails WHERE sequence = ?').get('connect-site')
}

beforeEach(() => {
  sqlite = migratedSqlite()
  db = proDatabase(sqlite)
  seedUser(sqlite, 1, EMAIL)
  sqlite.prepare('UPDATE users SET name = ?, gscdump_user_id = ?, gscdump_api_key = ? WHERE user_id = 1').run('Owner Example', 'gscdump-user-1', 'test-key')
  sent = []
  accountStatus = 'ready'
  properties = [{ siteUrl: 'sc-domain:studio-example.de', permissionLevel: 'siteOwner' }]
  lifecycleFails = false
  propertyListFails = false
  vi.stubGlobal('useDrizzle', () => db)
})

describe('enrolment on a Google connect', () => {
  it('enrols a user whose Team has 0 Sites, due 24 hours later', async () => {
    expect(await connectGoogle()).toEqual({ _tag: 'Enrolled', nextSendAt: hoursAfterConnect(24) })
    expect(connectSiteRow()).toEqual({ stepIndex: 0, status: 'active' })
  })

  it('does not enrol a user whose Team already has a Site', async () => {
    connectSite()
    expect(await connectGoogle()).toEqual({ _tag: 'HasSite' })
    expect(connectSiteRow()).toBeUndefined()
  })

  it('enrols once, so a second Google connect never sends a second email', async () => {
    await connectGoogle()
    expect(await connectGoogle(hoursAfterConnect(2))).toEqual({ _tag: 'AlreadyEnrolled' })

    await run(hoursAfterConnect(24))
    expect(await connectGoogle(hoursAfterConnect(30))).toEqual({ _tag: 'AlreadyEnrolled' })
    await runHourly(31, 80)

    expect(subjects()).toEqual([HAS_PROPERTY_SUBJECT])
  })

  it('enrols nobody while NUXT_ONBOARDING_DRIP_ENABLED is false', async () => {
    expect(await connectGoogle(T0, false)).toEqual({ _tag: 'Held' })
    expect(connectSiteRow()).toBeUndefined()
  })
})

describe('sending', () => {
  it('sends the connect-a-Site email after 24 hours when the account lists a property, without naming it', async () => {
    await connectGoogle()

    await run(hoursAfterConnect(23))
    expect(sent).toEqual([])

    await run(hoursAfterConnect(24))
    const [{ message }] = sent as [{ message: OutgoingEmail }]
    expect(message.to).toBe(EMAIL)
    expect(message.subject).toBe(HAS_PROPERTY_SUBJECT)
    expect(message.textBody.startsWith('Hi Owner,\n')).toBe(true)
    expect(message.textBody).toContain(`${CONNECT_SITE_URL}\n`)
    expect(message.textBody).not.toContain('studio-example.de')
    expect(message.headers!['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click')
    expect(connectSiteRow()).toEqual({ stepIndex: 0, status: 'completed' })
  })

  it('sends the no-property email when the Google account lists no Search Console property', async () => {
    properties = []
    await connectGoogle()

    await run(hoursAfterConnect(24))

    expect(subjects()).toEqual([NO_PROPERTY_SUBJECT])
    expect(sent[0]!.message.textBody).toContain('Connect another Google account')
    expect(sent[0]!.message.textBody).toContain('Add and verify a property')
    expect(sent[0]!.message.textBody).toContain(`${CONNECT_SITE_URL}\n`)
    expect(connectSiteRow()).toEqual({ stepIndex: 0, status: 'completed' })
  })

  it('completes without sending when a Site was connected before the email was due', async () => {
    await connectGoogle()
    connectSite()

    const result = await run(hoursAfterConnect(24))
    await runHourly(25, 80)

    expect(result).toMatchObject({ _tag: 'Ran', report: { sent: 0, completed: 1 } })
    expect(sent).toEqual([])
    expect(connectSiteRow()).toEqual({ stepIndex: 0, status: 'completed' })
  })

  it.each([
    ['the lifecycle read', () => { lifecycleFails = true }],
    ['the property list read', () => { propertyListFails = true }],
  ])('sends nothing when %s fails, and tries again on the next run', async (_, fail) => {
    await connectGoogle()
    fail()

    const failed = await run(hoursAfterConnect(24))
    expect(failed).toMatchObject({ _tag: 'Ran', report: { sent: 0, waiting: 1 } })
    expect(sent).toEqual([])
    expect(connectSiteRow()).toEqual({ stepIndex: 0, status: 'active' })

    lifecycleFails = false
    propertyListFails = false
    properties = []
    await run(hoursAfterConnect(24 + 1 / 6))

    expect(subjects()).toEqual([NO_PROPERTY_SUBJECT])
  })

  it('never guesses a variant while gscdump says the Google grant needs attention, and ends after 7 days', async () => {
    accountStatus = 'reauth_required'
    properties = []
    await connectGoogle()

    for (let day = 0; day <= 8; day++)
      await run(hoursAfterConnect(24 + day * 24))

    expect(sent).toEqual([])
    expect(connectSiteRow()).toEqual({ stepIndex: 0, status: 'completed' })
  })

  it('cancels the email for an address that unsubscribed from product updates', async () => {
    await optOut(db, { email: EMAIL, category: 'lifecycle', source: 'link', now: T0 })
    await connectGoogle()

    await run(hoursAfterConnect(24))

    expect(sent).toEqual([])
    expect(connectSiteRow()).toEqual({ stepIndex: 0, status: 'cancelled' })
  })
})

describe('sharing a day with the onboarded welcome', () => {
  it('holds the welcome until 24 hours after the connect-a-Site email when a Site follows it', async () => {
    // Signup enrols `onboarded`; its welcome waits for a Site.
    await enrolOnboardingDrip({ db, onboardingDripEnabled: true, now: T0 }, 1)
    await connectGoogle()

    await runHourly(1, 24)
    connectSite()
    await runHourly(25, 80)

    expect(subjects()).toEqual([HAS_PROPERTY_SUBJECT, WELCOME_SUBJECT])
    const [first, second] = sent
    expect(second!.at.getTime() - first!.at.getTime()).toBeGreaterThanOrEqual(24 * HOUR_MS)
  })

  it('ends the connect-a-Site email without sending once the welcome went out, even after the Site is gone', async () => {
    await enrolOnboardingDrip({ db, onboardingDripEnabled: true, now: T0 }, 1)
    await connectGoogle()
    connectSite()

    await run(hoursAfterConnect(1))
    sqlite.prepare('DELETE FROM sites').run()
    await runHourly(2, 80)

    expect(subjects()).toEqual([WELCOME_SUBJECT])
    expect(connectSiteRow()).toEqual({ stepIndex: 0, status: 'completed' })
  })
})
