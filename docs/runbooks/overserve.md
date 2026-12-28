# Active-User Over-Serve Contract

Site contract for `requestindexing.com` under the shared `overserve` Skill in `harlan-agent-kit`.

## Sweep Ledger, Active-User Rule, and Stage 2B

- **Sweep ledger:** Track `requestindexing.com` sweeps in `~/notes/overserve-tracker-requestindexing.md`.
- **Active user:** Connected Google Search Console, or ran URL Inspections or Submissions, within the last 30 days.
- **Stage 2B:** `DISABLED`. Run a lightweight live check only to verify hosting, a sitemap, an IndexNow key, or one verdict.

## Value Rubric

Evaluate every walkthrough against the shared 3-horizon test and these product bars:

- **Core bar:** "Get your pages indexed: one small app." Within 2 minutes, an owner sees indexed status, why pages stopped, and the next plain-English fix.
- **First Site report clarity:** Non-technical owners must understand why pages stopped. Flag developer jargon, raw `gscdump` error strings, and query-builder clutter.
- **Submission and IndexNow friction:** IndexNow key checks must fit the owner's real host, show clear receipts, and run automatic sending cleanly. Keep sitemaps, coverage changes, Free allowance copy, and Watched URLs clear and trustworthy.
- **Scope fence:** Never fault Request Indexing for lacking a full SEO suite, backlinks, keyword tracking, or crawler observability.

## Admin API and Data Access

Extract `NUXT_ADMIN_API_KEY` from `.env` without running `source .env` or printing the key:

```bash
RI_ADMIN_API_KEY=$(grep -m1 '^NUXT_ADMIN_API_KEY=' .env | cut -d= -f2- | tr -d "\"'")
```

Send `x-admin-api-key: $RI_ADMIN_API_KEY` to read-only admin routes:

- **Primary Stage 1 dossier (1 call):** `GET /api/admin/users/<numericId>/overserve` (`apps/admin/server/api/admin/users/[id]/overserve.get.ts`). Accepts a positive numeric user ID only (`publicId` returns `400`). Returns `user` (`gscdumpUserId`, `gscdumpConnected`, `onboardingAnswers`, billing), `sites`, latest 50 `recentEvents`, 30-day `outbound` (`dripEmails`, `notifications`, `optouts`), and 30-day redacted `friction` (`feedback`, `failedJobs`, `runtimeErrors`). `users.gscdump_api_key` never leaves D1.
- **Drill-down routes:** `/api/admin/users`, `/api/admin/sites`, `/api/admin/jobs`, `/api/admin/funnel`, `/api/admin/daily-health`, `/api/admin/analytics/customer-insights`, and `/api/admin/users/<numericId>/integration-activity` (numeric user ID only). All accept `x-admin-api-key` or an admin browser session.
- **D1 read-only fallback:** Use `cf d1 query 233eb802-c278-4900-9dcb-7f0316eed6b4 --sql "..."` only when admin routes cannot answer. Omit `--remote` and `--json`.

## Read-Only Admin View

### Headless primary path (Stage 2A)

1. Call `POST /api/admin/users/<numericId>/view` (`apps/admin/server/api/admin/users/[id]/view.post.ts`) with `x-admin-api-key: $RI_ADMIN_API_KEY`. It accepts a positive numeric user ID only, rejects admin accounts with `403`, and mints a 10-minute `readOnly: true` `nuxt-auth-session` cookie.
2. Load the returned `Set-Cookie` value into an isolated `agent-browser --session` context so Harlan's admin browser session stays untouched.
3. Never send `x-admin-api-key`, `x-api-key`, or `authorization` with an active `adminView` cookie. `layers/pro-saas/server/middleware/00-admin-view.ts` and `apps/admin/server/utils/admin.ts` reject header mixing with `403`.
4. Before filing a `403` or `Access denied` from Stage 2A, check `layers/pro-saas/shared/admin-view-policy.ts`. It allows only:
   - Exit routes: `DELETE /api/_auth/session` and `GET /auth/logout` (allowed even after expiry).
   - `POST` queries: `/api/(_gscdump/analytics|pro/gsc/search)/v1/sites/<id>/(rows|reports|reports/detail)`.
   - `GET` and `HEAD`: `/pro/dashboard/**`, `/pro/onboarding`, static assets, listed account reads, Site and Team reads (`cohorts`, `investigations`, `indexnow-host-hints`, `sitemap-liveness`, `google-grant`, `first-report`, Team `audit`/`invitations`/`members`), and `gscdump` v1 proxy reads. Every other route returns `403`.
5. `layers/pro-gsc/server/utils/gscdump-v1-proxy-handler.ts` checks `isAdminView(event)` and skips writing the `site_evidence_viewed` funnel milestone during read-only view.

### Manual browser fallback

1. Open `https://requestindexing.com/admin/users` in the signed-in admin Chrome profile and select **View as user**.
2. When finished, select **Exit user view** in the top banner (`DELETE /api/_auth/session`).
3. Browser mode replaces the admin cookie, so sign in at `/login?redirect=%2Fadmin%2Fusers` before the next user.

## Cross-System Correlation (`gscdump.com` and Webhooks)

- **Engine dossier:** Pass `user.gscdumpUserId` from the Request Indexing dossier to `gscdump.com` `GET /api/admin/users/<gscdumpUserId>/overserve`. Check `mcpAndApiUsage.analyticsEngine.partnerTotals`, `sites` sync and hold state, `bing`, and `indexNow` before attributing data or usage gaps.
- **Partner webhooks:** `layers/pro-gsc/server/api/webhooks/gscdump.post.ts` receives `gscdump.com` events at `POST /api/webhooks/gscdump`. On `site.auth.failed`, it sets local `gscdumpSyncStatus` to `error`, schedules onboarding reconcile, and sends one deduped permission-lost email linking to `/pro/dashboard/integrations` for Search Console reconnection.
- **Shared indexing UI pin:** Before filing a shared indexing UI defect, check the pinned `@nuxtseo/pro-indexing` version in `pnpm-workspace.yaml` (referenced via `catalog:` in `package.json`) to see whether the fix already shipped upstream.

## Consent-Required Settings

Never change owner settings without explicit owner consent:

- Connected Google Search Console properties, Bing links, or Sites
- Team members, API keys, or billing state
- IndexNow keys, automatic sending, Watched URLs, or Investigation notes
- Product updates preferences

## Product Vocabulary Guards (`GLOSSARY.md`)

Enforce `GLOSSARY.md` in reports, outreach drafts, and fix PRs:

- **Site and Team:** Use `Site` (never `project`; Google Cloud project stays its own term) and `Team` (never `Workspace`).
- **Connect and Link:** Use `Connect` for attaching a Site or granting Google or Bing access (never `add`, `create`, or `register` a Site). Use `link` for per-Site Integration binding (never `connect`, `bind`, `attach`, or `sync`).
- **Integration:** Use `Integration` (never `connector`, `plugin`, `hookup`, `service`, or `third party`).
- **Submission and channels:** Use `Submission` and `notification accepted` (never `request`, `push`, `ping`, `indexed successfully`, or `guaranteed indexing`). Keep `Indexing API` (Google only) separate from `IndexNow` (Bing and participating engines, never Google, never `Bing submission`). Use `Automatic sending` (never `auto-submit` or `automatic indexing`).
- **Quota vs Free allowance:** `quota` is Google's daily Indexing API ceiling per Cloud project. `Free allowance` is gscdump's free ceiling on Sites, Preserved rows, and URL Inspections. Never swap them or use `plan`, `tier`, `credit`, or bare `limit`.
- **Other product nouns:** Use `Held` (never `paused`, `suspended`, or `blocked`), `API key` (never `token` or `secret`), `Hosted mode` / `--mode hosted` (never `cloud mode` or `--mode cloud`), `Investigation` (never `inspection`, `audit`, or `triage`), `Product updates` (never `newsletter` or `marketing emails`), and `Agent setup` / `Setup prompt` / `Coding agent` / `Skip agent setup`.

## `VISION.md` Routing Boundary

Route every confirmed defect or product gap to its owning repository:

- **`requestindexing.com`:** Single-purpose indexing UX, First Site report, hosting-first IndexNow setup, sitemaps, `/pro/dashboard/integrations` recovery guidance, Watched URLs UI, plain-English Free allowance copy, and onboarding drips.
- **`~/sites/gscdump.com`:** Sync, archive, URL Inspection, Submission execution and receipts, quota and Free allowance enforcement, Bing and IndexNow engine state, MCP server, and CLI.
- **`@gscdump/sdk`:** Public v1 client, webhook signature verification, and shared protocol wrappers (with `@gscdump/contracts` for protocol schemas).
- **`@nuxtseo/pro-indexing`:** Shared indexing UI views and flows reused across sites (plus `@nuxtseo/pro-shell` and `@nuxtseo/pro-search` for shared shell and search views).
- **`@nuxtseo/design-system`:** Shared UI primitives, tokens, tables, alerts, and formatting helpers.
