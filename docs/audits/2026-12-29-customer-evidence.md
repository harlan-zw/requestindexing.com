---
scope: 30-day Agent-first reversal gate and customer evidence, measured from production on 2026-12-29
feeds: MARKETING.md (audience, channels, boundary reversal gate), VISION.md (who it is for), COPY.md (IndexNow default platform)
snapshot: 2026-12-29. Every figure is dated. Rerun the appendix queries before you quote a figure.
privacy: aggregates only. No email address, email domain, user ID, name, or Site hostname appears here.
---

# Customer evidence, 2026-12-29

30-day follow-up after [the 2026-11-28 snapshot](2026-11-28-customer-evidence.md) (baseline [2026-11-17](2026-11-17-customer-evidence.md)).
This packet evaluates the `MARKETING.md` 30-day Agent-first onboarding reversal gate and the IndexNow unknown-host default.
Figures are status. They rot. Rerun the appendix queries before reusing one.

---

## Founder decisions

| Decision | Evidence (2026-11-29 to 2026-12-29) | Gate status |
|---|---|---|
| **1. Reverse Agent setup as Step 1?** (`MARKETING.md`, `VISION.md`) | Among signups that acted on Step 1, **59% skipped** (10 of 17 in 30d; **70%**, 7 of 10, in Dec 10 to Dec 29). Of 7 accounts that picked an agent, **71% finished Connect Google** (5 of 7), and **0 picked Coding agent**. Downstream on gscdump: **1** `agent_entries` row across 17 linked accounts since Nov 29 (1 of 178 overall), **0** `cli_sessions`, **0** `mcp_grant_generations`, **0** `partner_issued_user_api_keys`. | **Gate 1 (most skip) triggered** among acting users (59% 30d; 70% Dec 10 to Dec 29; 56% of all signups since Dec 7). **Gate 2 (<50% Google Connect) not triggered** (71%). |
| **2. Switch IndexNow unknown-host default from `'agent'` to `'manual'`?** (`COPY.md`) | **0 of 7** Step 1 agent selectors picked Coding agent. **92%** of open signups use consumer email (188 of 204). **78%** of linked accounts hold 1 Site (53 of 68). Downstream CLI and API key use on gscdump is **0**. Post-Nov 29 IndexNow verification rose to **50%** (2 of 4 started Sites), up from 14% (1 of 7). | **Needs founder call.** Audience is overwhelmingly non-developer site owners; `'manual'` matches who arrives, while `'agent'` matches the Agent-first bet. |

---

## Summary

1. **Most deciding signups skip Step 1 Agent setup.** In the 30-day window (2026-11-29 to 2026-12-29, `n=23`), 10 accounts selected `Skip agent setup` (43% of all signups; 59% of the 17 accounts with a Step 1 event), 7 selected an agent (30% of all; 41% of acting accounts), and 6 recorded no Step 1 event (26%). From 2026-12-10 to 2026-12-29 (`n=14`), skips rose to 7 of 10 acting accounts (70%; 50% of all signups).
2. **Accounts that select an agent still connect Google, but rarely connect an agent downstream.** In the 30-day window, 5 of 7 agent selectors (71%) finished Connect Google and 4 of 7 (57%) connected a Site (Dec 10 to Dec 29: 3 of 3 for both). By agent choice in 30d: Claude 3 (1 Google, 1 Site), ChatGPT 2 (2 Google, 1 Site), Gemini 2 (2 Google, 2 Sites), Coding agent 0. Across all 178 non-founder Request Indexing accounts linked to gscdump, only 1 holds an `agent_entries` row (0.6%; created since Nov 29), and 0 hold `cli_sessions`, `mcp_grant_generations`, `partner_issued_user_api_keys`, or `api_usage_events`.
3. **Site activation recovered past the 40% target after the Provisioning fix (`#493`).** In the 30-day window (2026-11-29 to 2026-12-29), Connect Google reached **65%** (15 of 23) and Site activation reached **48%** (11 of 23), beating the `MARKETING.md` 40% target. In the last 20 days (2026-12-10 to 2026-12-29, after `#578` and `#584`), Connect Google reached **71%** (10 of 14) and Site activation reached **57%** (8 of 14).
4. **Google evidence viewing now records on Site pages.** `site_evidence_viewed` began recording on 2026-12-08 (15 total rows). In the 30-day window, 7 of 23 signups (30%; 64% of the 11 Site-connected accounts) viewed Google evidence. In Dec 10 to Dec 29, 5 of 8 Site-connected accounts (63%) viewed Google evidence.
5. **IndexNow verification and automatic sending improved post-Nov 29.** Before 2026-11-29, 1 of 7 started Request Indexing Sites verified (14%), 0 turned on automatic sending, and 0 submissions succeeded. From 2026-11-29 to 2026-12-29, 2 of 4 started Sites verified (50%), 3 had `automatic_sending = 'on'` (75%; 2 verified and 1 unverified), and 2 automatic submissions ran for 66 URLs total (1 `accepted` for 21 URLs, 1 `pending` HTTP 202 for 45 URLs).
6. **One production Site hit a `key-file-blocked` shadow path.** Among post-Nov 29 IndexNow connections, 1 unverified Site held `verification_reason = 'key-file-blocked'` while `automatic_sending` stayed `'on'`. Hardening this UI path prevents the page from showing automatic sending as active when a firewall or WAF blocks verification.
7. **Organic search drives most signups; ChatGPT referrals cooled in December.** Across all 23 signups in the 30-day window (100% attributed), Google Search brought 11 (48%), Direct 7 (30%), Brave Search 2 (9%), Bing 2 (9%), and ChatGPT (`utm:chatgpt.com`) 1 (4%).

---

## 30-day Agent-first reversal gate (`MARKETING.md`)

`MARKETING.md` defines two reversal conditions for keeping Agent setup as Step 1:

1. Most new accounts in a 30-day window select **Skip agent setup**.
2. Under half of the accounts that choose an agent in that window finish **Connect Google**.

Note on instrumentation: `#493` merged on 2026-11-28 to track `agent_setup_selected` and `agent_setup_skipped`. The first `agent_setup_skipped` row in production appeared on 2026-12-07. Both the full 30-day window and the post-Dec 7 / post-Dec 10 windows appear below.

### Step 1 choice breakdown (non-founder open signups)

| Step 1 choice | 2026-11-29 to 2026-12-29 (30d) | Connected Google (30d) | Connected a Site (30d) | 2026-12-10 to 2026-12-29 (20d) | Connected Google (20d) | Connected a Site (20d) |
|---|---:|---:|---:|---:|---:|---:|
| `agent_setup_skipped` | 10 (43% all / 59% acting) | 6 (60%) | 5 (50%) | 7 (50% all / 70% acting) | 5 (71%) | 4 (57%) |
| `agent_setup_selected` | 7 (30% all / 41% acting) | 5 (71%) | 4 (57%) | 3 (21% all / 30% acting) | 3 (100%) | 3 (100%) |
| No Step 1 event recorded | 6 (26% all) | 4 (67%) | 2 (33%) | 4 (29% all) | 2 (50%) | 1 (25%) |
| **Total** | **23** | **15 (65%)** | **11 (48%)** | **14** | **10 (71%)** | **8 (57%)** |

Since the first recorded `agent_setup_skipped` event (2026-12-07 to 2026-12-29, `n=18`): 10 skipped (56% of all signups; 71% of 14 acting), 4 selected an agent (22% of all; 29% of acting), 4 recorded no Step 1 event.

### Selected agent breakdown (2026-11-29 to 2026-12-29)

| Chosen agent | Signups | Connected Google | Connected a Site |
|---|---:|---:|---:|
| Claude | 3 | 1 | 1 |
| ChatGPT | 2 | 2 | 1 |
| Gemini | 2 | 2 | 2 |
| Coding agent | 0 | 0 | 0 |
| **Total** | **7** | **5 (71%)** | **4 (57%)** |

### Downstream gscdump agent, CLI, MCP, and API activity (non-founder Request Indexing-linked accounts)

| Cohort (gscdump user created) | Linked accounts | `agent_entries` | `agent_entries` token issued | `cli_sessions` | `mcp_grant_generations` | `partner_issued_user_api_keys` |
|---|---:|---:|---:|---:|---:|---:|
| All linked accounts | 178 | 1 (0.6%) | 1 (0.6%) | 0 | 0 | 0 |
| Since 2026-11-24 (Agent Step 1 launch) | 22 | 1 (5%) | 1 (5%) | 0 | 0 | 0 |
| Since 2026-11-29 (30d window) | 17 | 1 (6%) | 1 (6%) | 0 | 0 | 0 |
| Since 2026-12-10 (20d window) | 10 | 0 (0%) | 0 (0%) | 0 | 0 | 0 |

The lone `agent_entries` row recorded client `unnamed` with consent approved and token issued. `api_usage_events` holds 0 rows across all 178 linked accounts.

---

## Cohort funnel (open signup, founder excluded)

Each step requires the earlier milestones. Evidence viewed counts accounts with `site_evidence_viewed`, `first_report_evidence_viewed`, or `page_evidence_viewed`.

| Cohort | Signed up | Connected Google | Connected a Site | Finished setup | Evidence viewed |
|---|---:|---:|---:|---:|---:|
| 2026-09-16 to 2026-10-18 | 94 | 60 (64%) | 45 (48%) | 43 (46%) | 1 (1%) |
| 2026-10-19 to 2026-11-16 | 66 | 34 (52%) | 18 (27%) | 18 (27%) | 0 (0%) |
| 2026-11-17 to 2026-11-23 | 13 | 9 (69%) | 3 (23%) | 3 (23%) | 1 (8%) |
| 2026-11-24 to 2026-11-28 | 8 | 4 (50%) | 1 (13%) | 1 (13%) | 1 (13%) |
| 2026-11-29 to 2026-12-09 | 9 | 5 (56%) | 3 (33%) | 3 (33%) | 2 (22%) |
| 2026-12-10 to 2026-12-29 | 14 | 10 (71%) | 8 (57%) | 8 (57%) | 5 (36%) |
| **30d combined (2026-11-29 to 2026-12-29)** | **23** | **15 (65%)** | **11 (48%)** | **11 (48%)** | **7 (30%)** |

- **Email mix (204 open signups):** 92% consumer email (188; 61 with linked Site, 32%) vs 8% custom domain (16; 7 with linked Site, 44%).
- **Sites per open-signup account with a linked Site (`n=68`):** 1 Site: 53 (78%), 2 Sites: 11 (16%), 3 Sites: 3 (4%), 4 Sites: 1 (1%).

---

## IndexNow verification and automatic sending (gscdump, non-founder Request Indexing Sites)

| Period | Verification state | Automatic sending | Verification reason | Sites | Accounts |
|---|---|---|---|---:|---:|
| Pre-2026-11-29 | Verified | `off` | `none` | 1 | 1 |
| Pre-2026-11-29 | Unverified | `off` | `key-file-not-found` | 4 | 4 |
| Pre-2026-11-29 | Unverified | `off` | `key-file-redirected-www` | 1 | 1 |
| Pre-2026-11-29 | Unverified | `off` | `none` | 1 | 1 |
| **Post-2026-11-29** | **Verified** | **`on`** | **`none`** | **2** | **2** |
| **Post-2026-11-29** | **Unverified** | **`on`** | **`key-file-blocked`** | **1** | **1** |
| **Post-2026-11-29** | **Unverified** | **`off`** | **`key-file-not-found`** | **1** | **1** |

### IndexNow submissions

| Period | Trigger | State | Submissions | Total URLs | Sites |
|---|---|---|---:|---:|---:|
| Pre-2026-11-29 | `manual` | `failed` | 1 | 104 | 1 |
| Post-2026-11-29 | `automatic` | `accepted` | 1 | 21 | 1 |
| Post-2026-11-29 | `automatic` | `pending` | 1 | 45 | 1 |

---

## Attribution (23 signups in 2026-11-29 to 2026-12-29; 54 total captured)

| Source | Landing | Signups (30d) | Connected Google (30d) | Connected a Site (30d) | Signups (all captured) |
|---|---|---:|---:|---:|---:|
| Google Search (`referral:google.com`) | `/` | 10 | 7 | 5 | 21 |
| Direct | `/pro/onboarding` | 4 | 2 | 1 | 8 |
| Direct | `/` | 3 | 2 | 2 | 6 |
| Brave Search (`referral:search.brave.com`) | `/` | 2 | 2 | 2 | 2 |
| Google Search (`referral:google.com`) | `/tools` | 1 | 0 | 0 | 3 |
| Bing (`referral:bing.com`) | `/` | 1 | 0 | 0 | 3 |
| Bing (`referral:bing.com`) | `/tools` | 1 | 1 | 1 | 1 |
| ChatGPT (`utm:chatgpt.com`) | `/tools` | 1 | 1 | 0 | 2 |
| ChatGPT (`utm:chatgpt.com`) | `/` | 0 | 0 | 0 | 3 |
| Direct | `/pro/dashboard` | 0 | 0 | 0 | 2 |
| Direct | `/tools` | 0 | 0 | 0 | 1 |
| DuckDuckGo (`referral:duckduckgo.com`) | `/` | 0 | 0 | 0 | 1 |
| GitHub (`referral:github.com`) | `/` | 0 | 0 | 0 | 1 |

---

## Free tools, About you, investigations, and feedback

- **Free tools (`dataforseo_requests`):** 323 distinct IP hashes total; 318 used a tool on 1 day only (98.5%).
- **About you (`users.onboarding_answers`, non-founder):** 18 accounts closed the card (10 provided at least one structured answer; 8 closed empty). Reported roles: `solo` (5), `business-owner` (2), `agency` (1), `tool-builder` (1). Reported SEO experience: `basics` (4), `new` (2).
- **Investigations and feedback:** `indexing_investigations` holds 0 rows; `feedback` holds 5 rows.

---

## Appendix: queries

Run read-only against Request Indexing D1 (`233eb802-c278-4900-9dcb-7f0316eed6b4`) and gscdump D1 (`61957ece-dce9-4073-bab3-8a5af8025ff6`) using `cf d1 query <database_id> --sql "<sql>"`.

```sql
-- Request Indexing D1: Cohort funnel and evidence views (founder excluded)
WITH base AS (
  SELECT u.user_id, u.onboarding_completed_at,
    date(s.created_at / 1000, 'unixepoch') AS signup_date,
    EXISTS(SELECT 1 FROM pro_events e WHERE e.user_id = u.user_id AND e.type = 'gsc_connected') AS gsc,
    EXISTS(SELECT 1 FROM pro_events e WHERE e.user_id = u.user_id AND e.type = 'site_added') AS site,
    EXISTS(SELECT 1 FROM pro_events e WHERE e.user_id = u.user_id AND e.type IN ('page_evidence_viewed', 'first_report_evidence_viewed', 'site_evidence_viewed')) AS evidence
  FROM users u
  JOIN pro_events s ON s.user_id = u.user_id AND s.type = 'signed_up'
  WHERE u.email NOT LIKE '%@harlanzw.com'
)
SELECT
  CASE
    WHEN signup_date < '2026-10-19' THEN '2026-09-16 to 2026-10-18'
    WHEN signup_date < '2026-11-17' THEN '2026-10-19 to 2026-11-16'
    WHEN signup_date < '2026-11-24' THEN '2026-11-17 to 2026-11-23'
    WHEN signup_date < '2026-11-29' THEN '2026-11-24 to 2026-11-28'
    WHEN signup_date < '2026-12-10' THEN '2026-11-29 to 2026-12-09'
    ELSE '2026-12-10 to 2026-12-29'
  END AS cohort,
  COUNT(*) AS signed_up,
  SUM(gsc) AS gsc_connected,
  SUM(gsc AND site) AS site_connected,
  SUM(gsc AND site AND onboarding_completed_at IS NOT NULL) AS finished,
  SUM(evidence) AS evidence_viewed
FROM base GROUP BY 1 ORDER BY 1;

-- Request Indexing D1: 30-day Step 1 Agent setup choice breakdown
WITH base AS (
  SELECT u.user_id,
    date(s.created_at / 1000, 'unixepoch') AS signup_date,
    EXISTS(SELECT 1 FROM pro_events e WHERE e.user_id = u.user_id AND e.type = 'gsc_connected') AS gsc,
    EXISTS(SELECT 1 FROM pro_events e WHERE e.user_id = u.user_id AND e.type = 'site_added') AS site,
    EXISTS(SELECT 1 FROM pro_events e WHERE e.user_id = u.user_id AND e.type = 'agent_setup_selected') AS sel,
    EXISTS(SELECT 1 FROM pro_events e WHERE e.user_id = u.user_id AND e.type = 'agent_setup_skipped') AS skip
  FROM users u
  JOIN pro_events s ON s.user_id = u.user_id AND s.type = 'signed_up'
  WHERE u.email NOT LIKE '%@harlanzw.com'
    AND date(s.created_at / 1000, 'unixepoch') >= '2026-11-29'
)
SELECT
  CASE WHEN sel AND skip THEN 'both' WHEN sel THEN 'agent_selected' WHEN skip THEN 'agent_skipped' ELSE 'no_event' END AS choice,
  COUNT(*) AS accounts_30d,
  SUM(gsc) AS gsc_30d,
  SUM(gsc AND site) AS site_30d,
  SUM(signup_date >= '2026-12-10') AS accounts_20d,
  SUM(signup_date >= '2026-12-10' AND gsc) AS gsc_20d,
  SUM(signup_date >= '2026-12-10' AND gsc AND site) AS site_20d
FROM base GROUP BY 1;

-- gscdump D1: Downstream agent, CLI, MCP, and API key adoption (Request Indexing linked accounts)
WITH ri_partners AS (
  SELECT id FROM partners WHERE lower(name) LIKE '%request%index%'
),
ri_users AS (
  SELECT DISTINCT u.user_id, u.public_id, u.google_id, u.email, date(u.created_at, 'unixepoch') AS created_date
  FROM users u
  WHERE u.email NOT LIKE '%@harlanzw.com'
    AND (
      u.token_source_partner_id IN (SELECT id FROM ri_partners)
      OR EXISTS(SELECT 1 FROM partner_user_keys pk WHERE pk.user_id = u.user_id AND pk.partner_id IN (SELECT id FROM ri_partners))
    )
)
SELECT COUNT(*) AS accounts,
  SUM(EXISTS(SELECT 1 FROM agent_entries ae WHERE ae.user_id = ru.user_id)) AS with_agent_entry,
  SUM(EXISTS(SELECT 1 FROM cli_sessions cs WHERE cs.user_id = ru.user_id)) AS with_cli_session,
  SUM(EXISTS(SELECT 1 FROM mcp_grant_generations mg WHERE mg.oauth_user_id IN (CAST(ru.user_id AS TEXT), ru.public_id, ru.google_id, ru.email))) AS with_mcp_grant,
  SUM(EXISTS(SELECT 1 FROM partner_issued_user_api_keys ak WHERE ak.user_id = ru.user_id)) AS with_user_api_key
FROM ri_users ru;

-- gscdump D1: IndexNow connections for Request Indexing Sites (pre vs post 2026-11-29)
WITH ri_partners AS (
  SELECT id FROM partners WHERE lower(name) LIKE '%request%index%'
),
ri_sites AS (
  SELECT DISTINCT us.id AS site_id, us.user_id
  FROM user_sites us JOIN users u ON u.user_id = us.user_id
  WHERE u.email NOT LIKE '%@harlanzw.com'
    AND (
      us.partner_id IN (SELECT id FROM ri_partners)
      OR EXISTS(SELECT 1 FROM site_partner_attachments spa WHERE spa.site_id = us.id AND spa.partner_id IN (SELECT id FROM ri_partners))
      OR u.token_source_partner_id IN (SELECT id FROM ri_partners)
      OR EXISTS(SELECT 1 FROM partner_user_keys pk WHERE pk.user_id = u.user_id AND pk.partner_id IN (SELECT id FROM ri_partners))
    )
)
SELECT
  CASE WHEN date(ic.created_at, 'unixepoch') >= '2026-11-29' THEN 'post_2026-11-29' ELSE 'pre_2026-11-29' END AS period,
  CASE WHEN ic.verified_at IS NOT NULL THEN 'verified' ELSE 'unverified' END AS state,
  ic.automatic_sending,
  COALESCE(ic.verification_reason, 'none') AS reason,
  COUNT(*) AS sites,
  COUNT(DISTINCT rs.user_id) AS accounts
FROM indexnow_connections ic JOIN ri_sites rs ON rs.site_id = ic.site_id
GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 5 DESC;
```
