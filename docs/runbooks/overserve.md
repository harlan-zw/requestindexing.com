# Active-User Over-Serve Contract

This file defines the `requestindexing.com` contract for the shared `overserve` Skill in `harlan-agent-kit`.

## Active-User Definition and Stage 2B Policy

An active user connected Google Search Console, or ran URL Inspections or Submissions, within the last 30 days.

`Stage 2B: DISABLED`. Run a lightweight live-site check only to verify hosting, a sitemap, an IndexNow key, or one specific verdict.

## Value Rubric

Evaluate every walkthrough against the universal 3-horizon test and these product bars:

- **Core bar:** "Get your pages indexed: one small app." In under 2 minutes, an owner sees what is indexed, why pages stopped, and the next plain-English fix.
- **First Site report and "Why pages stop" clarity:** Non-technical site owners must understand why pages stopped. Flag developer jargon, raw `gscdump` error strings, and query-builder clutter.
- **Submission and IndexNow friction:** IndexNow key verification must fit the owner's real host, show clear receipts, and run automatic sending cleanly. Sitemaps, coverage changes, Free allowance copy, and Watched URLs must stay clear and trustworthy.
- **Scope fence:** Never fault Request Indexing for lacking a full SEO suite, backlinks, keyword tracking, or crawler observability.

## Data Access

Use strictly read-only queries during investigation:

- **D1 read-only SQL:** Run `cf d1 query 233eb802-c278-4900-9dcb-7f0316eed6b4 --sql "..."`. Omit `--remote` and `--json`.
- **Admin endpoints:** Read these routes with the signed-in admin session on `requestindexing.com`:
  - `/api/admin/users`, `/api/admin/sites`, `/api/admin/jobs`, `/api/admin/funnel`, `/api/admin/daily-health`
  - `/api/admin/analytics/customer-insights`, `/api/admin/users/<id>/integration-activity`
- **Engine correlation:** When diagnosing indexing cohorts or MCP and CLI usage, cross-reference the linked `gscdump.com` tenant database using the stored engine user ID.

## Read-Only Admin View

1. Open `https://requestindexing.com/admin/users` in the signed-in admin Chrome profile.
2. Select **View as user** (`POST /api/admin/users/<numericId>/view`) to start a 10-minute read-only session.
3. Never trigger mutations during review. `layers/pro-saas/server/middleware/00-admin-view.ts` and `layers/pro-saas/shared/admin-view-policy.ts` enforce the read-only allowlist.
4. If you see `403`, `Admin access required`, or `Access denied`, check `admin-view-policy.ts` first. Log a customer bug only when the policy allows the route.
5. When finished, select **Exit user view** in the top banner (`DELETE /api/_auth/session`). User view replaces the admin cookie, so sign in at `/login?redirect=%2Fadmin%2Fusers` before the next user.

## Consent-Required Settings

Never change owner settings without explicit owner consent:

- Connected Google Search Console properties, Bing links, or Sites
- Team members, API keys, or billing state
- IndexNow keys, automatic sending, Watched URLs, or Investigation notes
- Product updates preferences

## `VISION.md` Routing Boundary

Route every confirmed defect or product gap to its owning repository:

- **`requestindexing.com`:** Single-purpose indexing UX, First Site report, hosting-first IndexNow setup, sitemaps, recovery guidance, Watched URLs, and plain-English Free allowance copy.
- **`~/sites/gscdump.com`:** Underlying sync, archive, URL Inspection, Submission, quota, Free allowance enforcement, and MCP or CLI engine bugs.
- **`@nuxtseo/pro-indexing`:** Shared indexing UI package issues used across sites.
