import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Five equality lookups run on every webhook delivery and access check, and
// each of their columns carried no index, so sqlite read the whole table:
//
//   sites by gscdump_site_id    webhook receiver + `requireSiteAccess`
//   users by gscdump_user_id    webhook receiver resolving the owner
//   google_accounts by user_id  account reads on the dashboard
//   teams by owner_id           caller resolution
//   team_sites by site_id       gscdump proxy site-scope join
//
// A missed index is a query-plan regression, so the fixture seeds
// representative row counts (a one-row table makes the optimizer scan
// regardless of indexes), checks the plan turns SEARCH on the named index,
// and checks the returned rows stayed the same.
const MIGRATIONS_DIR = fileURLToPath(new URL('./migrations', import.meta.url))

// Large enough that the optimizer must choose between SCAN and SEARCH.
const ROWS = 40

function migratedDatabase(): DatabaseSync {
  const db = new DatabaseSync(':memory:')
  const files = readdirSync(MIGRATIONS_DIR).filter(name => name.endsWith('.sql')).sort()
  for (const name of files) {
    for (const statement of readFileSync(`${MIGRATIONS_DIR}/${name}`, 'utf8').split('--> statement-breakpoint')) {
      const sql = statement.trim()
      if (sql)
        db.exec(sql)
    }
  }
  return db
}

function explain(db: DatabaseSync, sql: string, ...params: number[]): string[] {
  return db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params).map(row => String(row.detail))
}

function seedTeam(db: DatabaseSync): void {
  db.exec(`INSERT INTO teams (team_id, public_id, name, personal_team) VALUES (1, 't_1', 'team-1', 1)`)
}

function seedUsers(db: DatabaseSync): void {
  seedTeam(db)
  for (let i = 1; i <= ROWS; i++) {
    db.exec(`INSERT INTO users (user_id, public_id, name, email, avatar, last_login, sub, current_team_id, gscdump_user_id)
      VALUES (${i}, 'u_${i}', 'user-${i}', 'user-${i}@example.com', '', 0, 'sub-${i}', 1, '${i === 1 ? 'gs-user-1' : 'gs-user-other'}')`)
  }
}

describe('admin user pagination', () => {
  it.each(['ASC', 'DESC'] as const)('paginates by creation time %s without a temporary sort', (direction) => {
    using db = migratedDatabase()
    seedUsers(db)
    // Permute creation times so primary key order cannot satisfy the query.
    const fixture = Array.from({ length: ROWS }, (_, i) => ({
      user_id: i + 1,
      email: `user-${i + 1}@example.com`,
      created_at: ((i + 1) * 17) % 41,
    }))
    const update = db.prepare('UPDATE users SET created_at = ? WHERE user_id = ?')
    for (const row of fixture)
      update.run(row.created_at, row.user_id)

    const ordered = fixture.toSorted((a, b) => direction === 'ASC' ? a.created_at - b.created_at : b.created_at - a.created_at)
    for (const offset of [0, 25, 50]) {
      const query = `SELECT user_id, email, created_at FROM users ORDER BY created_at ${direction} LIMIT 25 OFFSET ${offset}`
      expect(db.prepare(query).all()).toEqual(ordered.slice(offset, offset + 25))
      expect(explain(db, query).filter(detail => detail.includes('USE TEMP B-TREE'))).toEqual([])
    }
  })
})

describe('engine mirror and account lookup indexes', () => {
  it('searches sites by gscdump_site_id instead of scanning', () => {
    const db = migratedDatabase()
    seedTeam(db)
    for (let i = 1; i <= ROWS; i++) {
      db.exec(`INSERT INTO sites (id, public_id, team_id, property, active, gscdump_site_id)
        VALUES ('s${i}', 's_${i}', 1, 'https://${i}.com/', 1, '${i === 1 ? 'gs-site-1' : 'gs-site-other'}')`)
    }

    const rows = db.prepare(`SELECT id FROM sites WHERE gscdump_site_id = ?`).all('gs-site-1')
    expect(rows).toEqual([{ id: 's1' }])

    const plan = explain(db, `SELECT id FROM sites WHERE gscdump_site_id = 'gs-site-1'`)
    expect(plan.some(detail => detail.includes('SEARCH sites USING INDEX sites_gscdump_site_id_idx'))).toBe(true)
    expect(plan.some(detail => detail.includes('SCAN sites'))).toBe(false)
  })

  it('searches users by gscdump_user_id instead of scanning', () => {
    const db = migratedDatabase()
    seedUsers(db)

    const rows = db.prepare(`SELECT user_id FROM users WHERE gscdump_user_id = ?`).all('gs-user-1')
    expect(rows).toEqual([{ user_id: 1 }])

    const plan = explain(db, `SELECT user_id FROM users WHERE gscdump_user_id = 'gs-user-1'`)
    expect(plan.some(detail => detail.includes('INDEX users_gscdump_user_id_idx'))).toBe(true)
    expect(plan.some(detail => detail.includes('SCAN users'))).toBe(false)
  })

  it('searches teams by owner_id instead of scanning', () => {
    const db = migratedDatabase()
    seedUsers(db)
    db.exec(`UPDATE teams SET owner_id = 1 WHERE team_id = 1`)
    for (let i = 2; i <= ROWS; i++) {
      db.exec(`INSERT INTO teams (team_id, public_id, name, personal_team, owner_id)
        VALUES (${i}, 't_${i}', 'team-${i}', 0, ${i})`)
    }

    const rows = db.prepare(`SELECT team_id FROM teams WHERE owner_id = ?`).all(1)
    expect(rows).toEqual([{ team_id: 1 }])

    const plan = explain(db, `SELECT team_id FROM teams WHERE owner_id = 1`)
    expect(plan.some(detail => detail.includes('SEARCH teams') && detail.includes('teams_owner_id_idx'))).toBe(true)
    expect(plan.some(detail => detail.includes('SCAN teams'))).toBe(false)
  })

  it('searches google_accounts by user_id instead of scanning', () => {
    const db = migratedDatabase()
    seedUsers(db)
    db.exec(`INSERT INTO google_oauth_clients (client_id, client_secret, label) VALUES ('cid', 'secret', 'l')`)
    for (let i = 1; i <= ROWS; i++) {
      db.exec(`INSERT INTO google_accounts (user_id, type, payload, tokens, google_oauth_client_id)
        VALUES (${i}, 'auth', '{}', '{}', 1)`)
    }

    const rows = db.prepare(`SELECT google_account_id FROM google_accounts WHERE user_id = ?`).all(1)
    expect(rows).toEqual([{ google_account_id: 1 }])

    const plan = explain(db, `SELECT google_account_id FROM google_accounts WHERE user_id = 1`)
    expect(plan.some(detail => detail.includes('INDEX google_accounts_user_id_idx'))).toBe(true)
    expect(plan.some(detail => detail.includes('SCAN google_accounts'))).toBe(false)
  })

  it('searches team_sites by site_id instead of scanning', () => {
    const db = migratedDatabase()
    seedUsers(db)
    db.exec(`INSERT INTO google_oauth_clients (client_id, client_secret, label) VALUES ('cid', 'secret', 'l')`)
    db.exec(`INSERT INTO google_accounts (user_id, type, payload, tokens, google_oauth_client_id)
      VALUES (1, 'auth', '{}', '{}', 1)`)
    for (let i = 1; i <= ROWS; i++) {
      db.exec(`INSERT INTO sites (id, public_id, team_id, property, active, gscdump_site_id)
        VALUES ('s${i}', 's_${i}', 1, 'https://${i}.com/', 1, '${i === 1 ? 'gs-site-1' : 'gs-site-other'}')`)
      db.exec(`INSERT INTO team_sites (team_id, site_id, google_account_id) VALUES (1, 's${i}', 1)`)
    }

    // The gscdump proxy resolves site scope through this join on every call.
    const query = `SELECT sites.id, team_sites.team_id FROM sites
      LEFT JOIN team_sites ON team_sites.site_id = sites.id
      WHERE sites.gscdump_site_id = 'gs-site-1'`
    const rows = db.prepare(query).all()
    expect(rows).toEqual([{ id: 's1', team_id: 1 }])

    const plan = explain(db, query)
    expect(plan.some(detail => detail.includes('SEARCH team_sites') && detail.includes('team_sites_site_id_idx'))).toBe(true)
    expect(plan.some(detail => detail.includes('SCAN team_sites'))).toBe(false)
  })
})

function seedFailedJobs(db: DatabaseSync): void {
  const insert = db.prepare(`INSERT INTO failed_jobs
    (id, queue, job_type, user_id, site_id, payload, exception, attempts, max_attempts, failed_at)
    VALUES (?, 'default', 'fixture', ?, ?, '{}', 'fixture failure', 3, 3, ?)`)
  for (let i = 0; i < 1000; i++)
    insert.run(`unrelated-${i}`, 100 + i, `other-${i}`, 2000 + i)

  insert.run('old-user', 1, null, 999)
  insert.run('old-site', null, 'site-a', 998)
  insert.run('user-only', 1, null, 1000)
  insert.run('site-only', null, 'site-a', 1001)
  insert.run('both', 1, 'site-a', 1002)
  insert.run('second-site', 2, 'site-b', 1003)
  insert.run('unscoped', null, null, 1004)
}

describe('admin failure lookup indexes', () => {
  it('reads the latest 100 failures without sorting the table', () => {
    using db = migratedDatabase()
    seedFailedJobs(db)
    const query = 'SELECT * FROM failed_jobs ORDER BY failed_at DESC LIMIT 100'
    const rows = db.prepare(query).all()
    expect(rows.map(row => row.id)).toEqual(Array.from({ length: 100 }, (_, i) => `unrelated-${999 - i}`))

    const plan = explain(db, query)
    expect(plan.some(detail => detail.includes('USING INDEX'))).toBe(true)
    expect(plan.some(detail => detail.includes('TEMP B-TREE'))).toBe(false)
  })

  it.each([
    { scope: 'user_id = 1', column: 'user_id', ids: ['both', 'user-only'] },
    { scope: 'site_id = \'site-a\'', column: 'site_id', ids: ['both', 'site-only'] },
  ])('searches recent failures for $scope without scanning', ({ scope, column, ids }) => {
    using db = migratedDatabase()
    seedFailedJobs(db)
    const query = `SELECT * FROM failed_jobs WHERE ${scope} AND failed_at >= 1000 ORDER BY failed_at DESC LIMIT 50`
    expect(db.prepare(query).all().map(row => row.id)).toEqual(ids)

    const plan = explain(db, query)
    expect(plan.some(detail => detail.includes('SEARCH failed_jobs') && detail.includes(`(${column}=? AND failed_at>?)`))).toBe(true)
    expect(plan.some(detail => detail.includes('SCAN failed_jobs'))).toBe(false)
    expect(plan.some(detail => detail.includes('TEMP B-TREE'))).toBe(false)
  })

  it('searches combined user and Site scope without duplicate failures', () => {
    using db = migratedDatabase()
    seedFailedJobs(db)
    const query = `SELECT * FROM failed_jobs
      WHERE (user_id = 1 OR site_id IN ('site-a', 'site-b')) AND failed_at >= 1000
      ORDER BY failed_at DESC LIMIT 50`
    expect(db.prepare(query).all().map(row => row.id)).toEqual(['second-site', 'both', 'site-only', 'user-only'])

    const plan = explain(db, query)
    for (const column of ['user_id', 'site_id'])
      expect(plan.some(detail => detail.includes('SEARCH failed_jobs') && detail.includes(`(${column}=? AND failed_at>?)`))).toBe(true)
    expect(plan.some(detail => detail.includes('SCAN failed_jobs'))).toBe(false)
    expect(db.prepare(query.replace('LIMIT 50', 'LIMIT 2')).all().map(row => row.id)).toEqual(['second-site', 'both'])
  })
})

describe('feedback triage lookup index', () => {
  it('filters feedback by status and orders by created_at DESC using feedback_status_created_idx', () => {
    using db = migratedDatabase()
    const insert = db.prepare(`INSERT INTO feedback (path, comment, status, created_at) VALUES (?, ?, ?, ?)`)
    for (let i = 1; i <= ROWS; i++) {
      const status = i % 4 === 0 ? 'new' : i % 4 === 1 ? 'triaged' : 'closed'
      insert.run(`/pro/dashboard/${i}`, `note-${i}`, status, ((i * 19) % 43) + 1000)
    }

    const query = `SELECT feedback_id, path, comment, status, created_at FROM feedback WHERE status = 'new' ORDER BY created_at DESC LIMIT 25`
    const rows = db.prepare(query).all()
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.every(row => row.status === 'new')).toBe(true)

    const plan = explain(db, query)
    expect(plan.some(detail => detail.includes('SEARCH feedback') && detail.includes('feedback_status_created_idx'))).toBe(true)
    expect(plan.some(detail => detail.includes('SCAN feedback'))).toBe(false)
    expect(plan.some(detail => detail.includes('USE TEMP B-TREE'))).toBe(false)
  })
})

describe('Search Console auth-health indexes', () => {
  it('finds due linked users in episode order without scanning or sorting users', () => {
    using db = migratedDatabase()
    seedUsers(db)
    db.exec(`
      UPDATE users SET gscdump_user_id = NULL WHERE user_id = 2;
      UPDATE users SET gsc_auth_failing_since = 900 WHERE user_id IN (2, 3, 8);
      UPDATE users SET gsc_auth_failing_since = 1000 WHERE user_id IN (4, 5, 6);
      UPDATE users SET gsc_auth_failing_since = 400 WHERE user_id = 7;
      UPDATE users SET gsc_auth_failing_since = 1001 WHERE user_id = 9;
      UPDATE users SET gsc_connection_lost_notified_at = 500 WHERE user_id = 5;
      UPDATE users SET gsc_connection_lost_notified_at = 501 WHERE user_id = 6;
      UPDATE users SET gsc_connection_lost_notified_at = 400 WHERE user_id = 7;
    `)
    const query = `SELECT user_id, gscdump_user_id FROM users
      WHERE gscdump_user_id IS NOT NULL AND gsc_auth_failing_since IS NOT NULL AND gsc_auth_failing_since <= ?
        AND (gsc_connection_lost_notified_at IS NULL OR (
          gsc_connection_lost_notified_at < gsc_auth_failing_since AND gsc_connection_lost_notified_at <= ?
        )) AND user_id NOT IN (?)
      ORDER BY gsc_auth_failing_since ASC, user_id ASC LIMIT ?`
    const params = [1000, 500, 3, 10]

    expect(db.prepare(query).all(...params).map(row => row.user_id)).toEqual([8, 4, 5])
    const plan = explain(db, query, ...params)
    expect(plan.some(detail => detail.includes('SEARCH users USING INDEX users_gsc_auth_due_idx'))).toBe(true)
    expect(plan.some(detail => detail.includes('TEMP B-TREE'))).toBe(false)
  })

  it('advances the auth-health cursor through linked users only', () => {
    using db = migratedDatabase()
    seedUsers(db)
    db.exec('UPDATE users SET gscdump_user_id = NULL WHERE user_id NOT IN (1, 5, 17, 25, 40)')
    const query = `SELECT user_id, gscdump_user_id FROM users
      WHERE gscdump_user_id IS NOT NULL AND user_id > ? AND user_id NOT IN (?)
      ORDER BY user_id ASC LIMIT ?`
    const params = [5, 17, 1]

    expect(db.prepare(query).all(...params)).toEqual([{ user_id: 25, gscdump_user_id: 'gs-user-other' }])
    const plan = explain(db, query, ...params)
    expect(plan.some(detail => detail.includes('SEARCH users USING COVERING INDEX users_gsc_auth_cursor_idx (user_id>?)'))).toBe(true)
    expect(plan.some(detail => detail.includes('TEMP B-TREE'))).toBe(false)
  })
})

describe('admin onboarding drip lookup index', () => {
  it('reads drip emails for one user in reverse creation order', () => {
    using db = migratedDatabase()
    seedUsers(db)
    const insert = db.prepare(`INSERT INTO drip_emails (user_id, email, sequence, next_send_at, created_at)
      VALUES (?, ?, ?, 0, ?)`)
    for (let i = 2; i <= ROWS; i++)
      insert.run(i, `user-${i}@example.com`, 'onboarded', i)
    insert.run(1, 'user-1@example.com', 'onboarded', 10)
    insert.run(1, 'user-1@example.com', 'connect-site', 20)

    const query = `SELECT drip_email_id, sequence, step_index, status, last_sent_at, next_send_at, completed_at, created_at
      FROM drip_emails WHERE user_id = ? ORDER BY created_at DESC`
    expect(db.prepare(query).all(1).map(row => row.sequence)).toEqual(['connect-site', 'onboarded'])
    const plan = explain(db, query, 1)
    expect(plan.some(detail => detail.includes('SEARCH drip_emails USING INDEX drip_emails_user_created_idx'))).toBe(true)
    expect(plan.some(detail => detail.includes('TEMP B-TREE'))).toBe(false)
  })
})
