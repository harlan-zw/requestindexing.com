# Glossary

Canonical vocabulary for Request Indexing. Every user-visible string, public API name, doc
heading, and route segment uses these terms and no synonyms.

Engine terms belong to gscdump. `@gscdump/contracts` and the gscdump glossary win for protocol
types, operation names, and source status values; this file never renames one. What it owns is
the vocabulary of this app: accounts, teams, the site list, and the dashboard.

## Map

| Term | Owner or source | Relationship | Customer word |
| --- | --- | --- | --- |
| Request Indexing | site.name and public brand | Product using several Google interfaces | Request Indexing |
| Site | sites table, dashboard/site route | Connected property represented in the product | Site |
| Team | teams table, dashboard/team route | Membership and Site access context | Team |
| Google Search Console property | Google property model | Google scope for ownership and inspection | property |
| Indexing API notification | Google urlNotifications resource | Reports a changed/deleted eligible URL | notification |
| URL Inspection | Google Search Console tool/API | Reports index information; manual tool also offers a request | URL Inspection |
| discovery | Google Search process | Finds a URL before fetching it | discovery |
| rendering | Google Search process | Executes page resources during processing | rendering |
| serving | Google Search process | Returns search results for a query | serving |
| crawling | Google Search process | Fetch precedes possible indexing | crawling |
| indexing | Google Search process | Inclusion decision after processing | indexing |
| signup | users table, /pro/onboarding | Account creation for a person | signup |
| onboarding | onboarding wizard, users.onboarding_completed_at | First-run setup an account completes once | setup |
| connect | Connect site controls, registerSite | Attaching a Site to a Team | connect |
| Integration | no table; `/pro/dashboard/integrations` | External service the app reads from: Google Search Console per account, Bing per Site | Integration |
| Link | gscdump Site binding; Bing `partner.sites.indexing.bing.link.create` | A Site has 0 or 1 link per Integration that reads it | link, linked |
| Onboarding Answers | users.onboarding_answers | User 0—1 set of optional answers from the About you card | About you |
| funnel milestone | pro_events table | First-time record of one step toward an active account | (internal) |
| Submission | gscdump Submission Receipt: Google (`google_indexing_submissions`, gscdump.com ADR-0016) and IndexNow (`indexnow_submissions`, ADR-0013) | Site 1—N Submission, unique on (site, idempotency key) in gscdump | "Submit", Submissions |
| Automatic sending | gscdump IndexNow connection `automaticSending` (gscdump.com ADR-0031) | Site 0—1 switch; creates IndexNow Submissions with `trigger: automatic` | Automatic sending, Automatic |
| IndexNow | gscdump `partner.sites.indexing.indexnow.*`, IndexNow page | Site 0—1 verified key; notifies participating search engines, never Google | IndexNow |
| Investigation | indexing_investigations table | Site 1—N Investigation, unique on (site, url, issue) | (not surfaced as a noun) |
| Quota | gscdump `google_indexing_quota_daily` (gscdump.com ADR-0016) | Cloud project 1—N Pacific-day counter, kept by gscdump | "quota" |
| Free allowance | gscdump `partner.users.entitlements.get` | Billing owner 1—1 per usage pool; gscdump sets and enforces it | Free allowance |
| Held | gscdump lifecycle site `hold` | Site 0—1 hold reason, before its first import | Held |
| API key | gscdump `partner.users.api_keys.*`, Developers page | User 1—N, at most 10; gscdump stores them, this app stores none | API key |
| Hosted mode | gscdump CLI `--mode hosted` | CLI access mode that reads the gscdump.com record; the other mode is Local | Hosted mode |
| Watched URL | gscdump `partner.sites.indexing.watched.*` | Site 1—N chosen URLs with scheduled URL Inspection | Watched URL, Watched URLs |
| Checkpoint | gscdump scheduled URL Inspection for a Watched URL | Watched URL 1—N retained observations | Checkpoint |
| onboarding drip | drip_emails table, `onboarded`, `connect-site`, and `first-verdicts` sequences | User 0—1 row per sequence, and 0—1 `first-verdicts` row per Site; `onboarded` sends three emails after onboarding, `connect-site` one email when Google connects with no Site, `first-verdicts` one email with Google's first URL Inspection verdicts for a new Site | (internal) |
| Product updates | notification_optouts, category `lifecycle` | Address 0—1 opt-out per category | product updates |
| Setup offer | `@nuxtseo/pro-shell` `ProShellSetupOffers`, dashboard home and Site page | Account 0 to 4 open offers on the home, Site 0 to 3 on its page, under "Next steps" | (the card title) |
| Onboarding Step | `@nuxtseo/pro-shell` Step registry, `FIRST_RUN_STEPS` and `DASHBOARD_CARD_STEPS` | Flow 1 to N steps, one Step state each | step |
| Agent setup | onboarding, decided 2026-11-24; connects gscdump's MCP server (`GSCDUMP_MCP_URL`) | Onboarding 0 to 1 Agent setup; ends in one agent connection or Skip agent setup | Agent setup |
| Setup prompt | Agent setup and each manual onboarding step | Manual step 0 to 1 Setup prompt; carries no secret | Setup prompt |
| Coding agent | Claude Code, Codex, Cursor, Copilot, OpenCode, and others | One of four Agent setup choices, beside Claude, ChatGPT, and Gemini | coding agent |
| Skip agent setup | the Agent setup button | Agent setup 1 to 1 button; opens the web flow and keeps progress | Skip agent setup |
| Feedback report | feedback table, Send feedback drawer | User 0 to N reports | feedback |
| Indexing capability | `@nuxtseo/pro-indexing` `IndexingSource` optional field; nuxtseo.com GLOSSARY.md owns the term | Source 0 to N capabilities; a missing one hides its section | (internal) |

Collisions: the product's submission history and Google's indexing state are different evidence. Never imply one proves the other. When a page shows Google's verdict after a Submission, "afterwards" shows order in time, never cause, and never a timeframe.

Agent setup is one concept in two places: the onboarding step, and the Agent setup section on the Developers page after onboarding. Both render one agent panel, with the same rows, steps, and Setup prompts. Developers adds a Connect action on each row, and the API keys below the panel. Neither place shows a connection status.

The Google Indexing API and IndexNow are separate channels. The Indexing API notifies Google only. IndexNow notifies Bing and other participating search engines, and Google is not one of them. Never call one channel by the other's name. Never imply that an IndexNow receipt says anything about Google.

Quota and Free allowance are different ceilings. Quota is Google's daily Indexing API ceiling for one Cloud project, which gscdump counts. The Free allowance is gscdump's ceiling on one account's Sites, Preserved rows, and URL Inspections. Never use one word for the other.

## Terms

### Request Indexing
**Is:** the product brand.
**Use for:** product references.
**Never:** RequestIndexer as an invented brand synonym.
**Casing:** Request Indexing.

### Site and Team
**Is:** existing dashboard concepts backed by sites and teams.
**Use for:** the corresponding product objects, with ordinary lowercase site/team in generic discussion.
**Never:** project as a substitute for a product Site. Google Cloud project remains its own term. Never Workspace for a Team. Code keeps `useCurrentWorkspace` and `ProWorkspace`, which mirror nuxtseo.com. The command palette keeps `workspace` as a search keyword, because a keyword is matched and never shown.
**Casing:** Match the visible product label when naming a control.

### Indexing API notification
**Is:** a URL_UPDATED or URL_DELETED notification sent to Google's Indexing API.
**Use for:** API receipt and metadata examples.
**Never:** indexed page, completed crawl, or indexing confirmation as synonyms for an accepted notification.
**Casing:** Indexing API; exact protocol literals remain uppercase.

### URL Inspection
**Is:** Google's inspection tool or API, identified explicitly when the distinction matters.
**Use for:** reading index information; only the manual tool offers its request-indexing action.
**Never:** Indexing API as a synonym.
**Casing:** URL Inspection.

### Discovery, crawling, rendering, indexing, and serving
**Is:** separate Google processes. Discovery finds a URL. Crawling fetches content. Rendering executes page resources. Indexing processes content and determines inclusion. Serving returns search results for a query.
**Use for:** the process supported by the evidence.
**Never:** interchangeable results of HTTP200. Notification receipt proves no crawl, index inclusion, or search appearance. URL Inspection reports Google’s stored evidence; its check time is not the time a processing stage completed.
**Casing:** lowercase in ordinary prose.

### Signup and onboarding
**Is:** signup creates the account; onboarding is the first-run setup the account completes once.
**Use for:** the two separate steps, named separately.
**Never:** registration or sign-up as a synonym for signup. Never wizard alone for onboarding.
**Casing:** lowercase in prose.

### Connect
**Is:** the act of attaching a Site to a Team. Every control in the product says Connect.
**Agent rows:** on the Developers page, Connect on an agent row opens that agent's Agent setup steps, as on gscdump.com. It names the agent's own sign-in to gscdump, the way Connect Bing names a grant.
**Use for:** prose and labels about attaching a Site.
**Never:** add, create, or register a Site in prose or in a label. Code keeps `registerSite` and the `site_added` value.
**Add and verify** is Google's own step for a Search Console property, so "Add and verify a property" is correct. It never names a Site: the reader adds and verifies the property, then connects the Site.
**Casing:** Match the visible label when naming a control.

### Integration
**Is:** one external service Request Indexing reads from: Google Search Console and Bing Webmaster Tools. A cross-cutting concept with no table of its own. Search Console state lives on `google_accounts` and gscdump's account status; Bing state lives in gscdump, per Site.
**Use for:** the Integrations page, its nav entry, and prose that covers more than one service at once.
**Never:** connector, plugin, hookup, service (as a countable noun), third party.
**Scope is part of the name.** Search Console authorises once per account. Bing authorises once per account and links per Site. A row that hides which one it is misreports coverage.
**Casing:** `Integration` in prose and UI, `integration` in identifiers.

### Link

**Is:** the binding between one Site and one Integration that reads it. Search Console links a Site to gscdump when the Site is connected. Bing links a Site with the Site owner's Bing grant, through gscdump's `partner.sites.indexing.bing.link.create`. gscdump owns the term.

**Use for:** the per-Site binding and its state: "Link Site", "Linked Sites", "2 of 3 Sites linked", "Not linked".

**Never:** connect, bind, attach, or sync for the per-Site binding. Connect names the grant ("Connect Bing", "Reconnect Bing") and attaching a Site to a Team.

**Casing:** lowercase in prose; `Link` only at the start of a label.

### Onboarding Answers
**Is:** what a user tells the optional About you step after Agent setup: role, site count, SEO experience, goals, and free text. Stored in `users.onboarding_answers`. `users.onboarding_answers_closed_at` records the first Continue or Skip for now. Answers stay editable during setup. The ids match nuxtseo.com and gscdump.com.
**Use for:** code, admin reports, and docs about these answers. The card heading says About you.
**Never:** profile, priorities, survey, or intents for the whole set. Intents names the goals question only.
**Casing:** `Onboarding Answers` in prose, `onboardingAnswers` in identifiers.

### Funnel milestone
**Is:** one first-time row in `pro_events` marking a step toward an active account.
**Use for:** internal analysis of signup, connect, and onboarding steps.
**Never:** conversion event or activation event as synonyms. This term is internal and has no customer word.
**Casing:** lowercase in prose; stored values stay snake_case.

### Submission

**Is:** one notification sent to a search engine, and its outcome. It goes through one channel: Google's Indexing API, for one URL, or IndexNow, for one or more URLs. gscdump sends it and keeps the Submission Receipt (gscdump.com ADR-0016 and ADR-0013); this app keeps no copy. A sitemap submission to Search Console is a separate act, and lowercase.

**Use for:** the act and the record. The control that starts it says **Submit**. The Site nav row and page that hold every channel say **Submissions**. The page for one channel names it: **Submit to Google** or **IndexNow**. Those two pages are reached from Submissions and have no nav row.

**Never:** request, push, ping, or index (as a verb). An accepted Submission is a notification a search engine received, never evidence that a page is indexed. The Banned table below holds that line.

**Exception:** a meta title may echo the searcher's own words, so the landing title says "Request Google Indexing". Searchers type "google index request". Body copy and controls keep Submit and Submission.

**Casing:** `Submission` in prose, `submit` on a control, `googleSubmission` and `indexNowSubmission` in identifiers.

### IndexNow

**Is:** the open protocol that gscdump uses to notify participating search engines about new or changed URLs on one Site. Bing is one of them. Google is not. Borrowed from the gscdump protocol, which owns the term and its Submission Receipt.

**Use for:** the IndexNow page, reached from Submissions, and the comparison with the Google Indexing API.

**Never:** Bing submission, because IndexNow reaches more engines than Bing. Never imply that IndexNow reaches Google.

**Casing:** `IndexNow`, one word, capital I and N.

### Automatic sending

**Is:** a per-Site IndexNow switch in gscdump. While it is on, gscdump sends the Site's new and changed sitemap URLs to IndexNow after each sitemap update. Each Submission it creates carries `trigger: automatic`. gscdump owns the term (gscdump.com ADR-0031). Request Indexing turns it on when a reader verifies an IndexNow key.

**Use for:** the switch on the IndexNow page, its state on Submissions, and the **Automatic** badge on a receipt.

**Never:** auto-submit, automatic indexing, or auto IndexNow. Never imply that it reaches Google, or that an engine indexed a URL it sent.

**Casing:** `Automatic sending` at the start of a label, `automatic sending` in prose, `automaticSending` in identifiers.

### Investigation

**Is:** a user's own status and note against one indexing issue on one URL. Table `indexing_investigations`. Statuses are `investigated`, `monitoring`, `false_positive`, `wont_fix`, `fixed`.

**Use for:** the tracker only. It records what a person decided, never what Google observed.

**Never:** inspection. A live inspection is gscdump's `inspect.create` operation and a different thing entirely. Also never audit, review, or triage.

**Casing:** `Investigation` in prose, `indexing_investigations` in identifiers.

### Quota

**Is:** Google's daily Indexing API publish quota for Request Indexing's Cloud project. gscdump counts it and refuses with `project_quota_spent` when it is gone. The per-Site cap of 5 Submissions a day is the **daily limit**, which gscdump also applies.

**Use for:** the project-wide ceiling in copy that explains a `project_quota_spent` refusal.

**Never:** credit, Free allowance, limit (bare), usage (as the customer word for the ceiling).

**Casing:** `quota` in prose, `projectQuota` in identifiers.

### Free allowance

**Is:** the most one account uses for free on each gscdump Meter: Sites, Preserved rows, and URL Inspections a month. gscdump sets the numbers and enforces them. This app reads them from `partner.users.entitlements.get` and never stores or copies them. Billing owner, Meter, and Preserved rows are gscdump terms.

**Use for:** refusals when a Site or a URL Inspection does not fit, the Usage page, the connect flow, and the 80% and 100% emails.

**Never:** plan, tier, credit, Quota, limit (bare). An exempt partner has no Free allowance, so never show one when gscdump answers `mode: 'exempt'`.

**Casing:** Free allowance, capital F, in prose and labels.

### Held

**Is:** the state of a Site that gscdump holds before its first import. The lifecycle `hold` field names the reason: `size_limit`, `sitemap_limit`, `size_unknown`, or `size_pending`. The app reads it live from gscdump and never mirrors it onto `sites`.

**Use for:** the badge in the site list and the site switcher, and the notice on the Site page.

**Never:** paused, suspended, blocked, or an error. A Held Site waits; nothing is broken.

**Casing:** Held as a badge, held in prose. Stored reason values stay snake_case.

### API key

**Is:** a revocable gscdump user credential, prefix `gsd_user_`, that signs in the gscdump CLI, MCP clients, and the API as one person. This app creates, lists, and revokes keys through gscdump's `partner.users.api_keys.*` operations and never stores a raw key. Borrowed from the gscdump glossary, which owns the term.

**Use for:** the keys on the Developers page, for scripts and SDKs. No Agent setup route needs one. A key named Agent setup came from the earlier Developers prompt, which carried a key.

**Never:** token, secret, or personal access token as a name for the key. "Bearer token" stays, because it names the HTTP scheme. Never use the term for the partner credential in `users.gscdumpApiKey`; no reader sees that credential.

**Casing:** `API key` in prose, `API keys` as a heading.

### Hosted mode

**Is:** the gscdump CLI access mode that reads the record gscdump.com keeps for the account. It does not call Google. The other mode is Local. Borrowed from the gscdump glossary, which owns the term.

**Use for:** CLI setup steps and the Coding agent Setup prompt.

**Never:** Cloud, cloud mode, the cloud. Since `@gscdump/cli` 4.3.0 the CLI rejects `--mode cloud`.

**Casing:** `Hosted mode` in prose, `--mode hosted` as the flag.

### Setup offer

**Is:** one "Next steps" card. The dashboard home shows Beta feedback, IndexNow, Bing, Watched URLs, and Connect another Site. A Site's page shows Beta feedback plus that Site's IndexNow and Watched URLs. A one-Site account never sees the home, so it meets them there. Each shows while its Setup completion is pending. Request Indexing shows no agent skill, MCP, or API offer. nuxtseo.com's glossary owns the term; `@nuxtseo/pro-shell` draws it.

**Use for:** code and docs about those cards.

**Never:** CTA card, nudge, or task in prose.

### Onboarding Step

**Is:** one step of a setup flow, registered on `@nuxtseo/pro-shell`'s Step registry: `agent`, `connect`, `sites` and `sync` in the first-run wizard, and `connect-site` and `connect-search-console` on the dashboard card. Its Step state (`Pending`, `Complete`, `Optional`, `Unknown`, `NotApplicable`) comes from this app's data.

**Use for:** code and docs about setup flows. The reader sees setup, never step ids.

### Agent setup

**Is:** the onboarding step that leads setup, decided 2026-11-24. The reader picks Claude, ChatGPT, Gemini, or a **Coding agent**, or selects Skip agent setup. Each agent connects to gscdump's MCP server, `https://gscdump.com/mcp`. Claude reaches it through gscdump's Claude listing, ChatGPT through gscdump's ChatGPT app, and Gemini as a custom app added by that URL. Request Indexing has no listing of its own. Every route still passes Connect Google, which has no Skip.

The step is `agent` in `FIRST_RUN_STEPS`. Its Step state is `Optional`, so resume never lands there. A new signup opens it by URL. The chosen agent rides `?agent=` through the Connect Google round trip.

One concept, two places, as in gscdump.com and nuxtseo.com. After onboarding, the Developers page holds the same agent panel in its Agent setup section. Settled 2026-11-24.

**Use for:** the onboarding step, its rail label, the Developers section, and docs about them.

**Never:** connect your agent, agent onboarding. Never a Setup offer: those are dashboard cards, and they carry no agent offer.

**Casing:** `Agent setup`, capital A, in prose and labels.

### Setup prompt

**Is:** the copyable prompt on an onboarding step that needs manual work. It tells the agent what to do, what to verify, and when to hand back to the reader. It sits above the direct action, and the direct action works without it. It fills in only identifiers the reader already sees, such as the Site host. It carries no secret: no API key, cookie, or token.

**Use for:** the prompt on Agent setup, on the Developers page, and on each manual onboarding step, and its copy control.

**Never:** agent prompt. Never for a prompt that carries an API key.

**Casing:** `Setup prompt`, capital S, in prose and labels.

### Coding agent

**Is:** an agent that runs a terminal in the reader's workspace, such as Claude Code, Codex, Cursor, Copilot, or OpenCode. They all take the same Setup prompt, so they are one Agent setup choice. Claude, ChatGPT, and Gemini are the others, and they run in a hosted chat.

**Use for:** the Agent setup choice, and prose about these clients.

**Never:** terminal agent, CLI agent.

**Casing:** `Coding agent` at the start of a label, `coding agent` in prose.

### Skip agent setup

**Is:** the button on Agent setup that leaves it for the web flow. The reader keeps their progress. It skips Agent setup only. Connect Google stays on the web flow, with no Skip.

**Use for:** that button, verbatim, and docs that name it.

**Never:** a bare Skip on this button, Skip for now, Continue without an agent.

**Casing:** `Skip agent setup`, exactly as written.

### Feedback report

**Is:** one message from the Send feedback drawer, stored in `feedback` with its diagnostics in `metadata`.

**Use for:** the drawer, the feedback endpoint, and the admin feedback resources.

**Never:** ticket or support request. A report gets no tracked reply.

### Product updates

**Is:** the optional emails Request Indexing sends. Today these are the three onboarding emails from Harlan, and his one email to an account that connected Google but no Site. One unsubscribe stops all of them. The stored category is `lifecycle`, the name nuxtseo.com uses, and nuxtseo.com labels it Product updates.

**Use for:** the unsubscribe pages, and any control that turns these emails on or off.

**Never:** newsletter, marketing emails, or lifecycle in prose. Never for an email about the account, such as a Free allowance email. Those always send and carry no unsubscribe link.

**Casing:** lowercase in prose; `Product updates` at the start of a heading or a label.

## Banned

| Never | Use instead | Why |
| --- | --- | --- |
| indexed successfully for an accepted notification | notification accepted | Receipt does not establish indexing. |
| guaranteed indexing | exact observed or documented outcome | No reviewed source establishes a guarantee. |
| cloud mode, `--mode cloud` | Hosted mode, `--mode hosted` | The gscdump CLI rejects `cloud` since 4.3.0. |
| auto-submit, automatic indexing | Automatic sending | It sends notifications. Engines decide indexing. |

These restrictions apply to prose meanings, not stored enum values or existing route segments.

## Open questions

Naming calls this file does not settle. Add one here, resolve it, fold the answer into the
entry above, then delete it from this list.

1. This file grew from a bounded article vocabulary accepted on 2026-09-15. It now covers the
   app's own nouns, but it has never been audited against every route segment and UI label.
   The Site, Team, and Connect entries say "match the visible product label", which is a
   deferral, not a decision. Settle each one against the shipped label.
2. The Search Console grant control says Connect and Reconnect, on Integrations, in onboarding
   ("Connect Google"), and in nuxtseo.com. The Connect entry reserves the verb for attaching a
   Site. Recommended: keep Connect for both, and name the object every time ("Connect a Site",
   "Connect Google"), because the grant label already ships in three places.
