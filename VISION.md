> **Get your pages indexed.** Search Console data and multi-engine submission, in one small app.

Built by [Harlan Wilton](https://harlanzw.com), maintainer of [Nuxt SEO](https://nuxtseo.com). Runs on the [gscdump](https://gscdump.com) protocol.

## The job

Someone types "request indexing" into Google because a page they published is not showing up. They want to know whether it is indexed, why it is not, and what to do about it. That is the entire product.

The name is the search intent, verbatim. Nothing else in the family can use it: gscdump sells the data plane to developers and agents, and its own vision says the name "self-selects developers and repels the non-technical SEO buyer, who reaches this data through consumer products built on the protocol." nuxtseo Pro sells the growth team. This is the consumer product that seat implies.

## Value contract

Three bars govern every feature, onboarding step, and retention loop:

- **Connect Google first, shared agent surface after.** Onboarding starts at Connect Google, then Connect Sites and the First Site report. Agent setup (Claude, ChatGPT, Gemini, or a coding agent connected to `gscdump`'s shared MCP server) lives on the Developers page inside the dashboard. Request Indexing builds no duplicate MCP server or CLI of its own.
- **Value in the first 10 minutes.** Within 10 minutes of signup, an owner connects Google and reaches real Google URL Inspection verdicts and plain-English reasons in their First Site report, or a cited answer in their agent, before full sitemap inspection finishes.
- **Monthly recurring value.** Day 1 answers why a page stopped; every month after earns a subscription through hands-free indexing operations across one or many Sites: automatic IndexNow sending on every sitemap update, scheduled URL Inspections on watched URLs, de-indexing and coverage-drop alerts, and monthly indexing change digests.

## What it does

- **Indexing status per URL.** What Google has indexed, what it has not, and the stated reason.
- **Submission.** Send job posting and livestream URLs to Google's Indexing API, and any URL to IndexNow for Bing and other participating engines.
- **Coverage over time.** Index percentage, transitions, and what changed since last week.
- **Sitemaps.** What you declared, what was discovered, what drifted.
- **The regular Search Console reads.** Queries, pages, countries, devices, with history kept past Google's 16-month window.

## What it is not

The non-goals are the point. This is a small product on purpose.

- **Not a Search Console replacement.** It consumes GSC; it does not reimplement it.
- **Not a guarantee.** Submission and observation are the product. Engines decide outcomes.
- **Not an engine.** Sync, storage, retention, and the multi-engine submission surface belong to gscdump. IndexNow arrived through the protocol. Bing submission arrives the same way when gscdump ships it, and is not rebuilt here.
- **Not an AI-visibility tool.** No crawler observability, no LLM citation tracking, no prerendering, no edge worker in the request path, and no injecting `llms.txt` into anyone else's site. That was the previous direction and it is dropped. Serving our own `llms.txt` through `nuxt-ai-ready` stays, because that is this site being readable, not a capability we sell.
- **Not a generic SEO platform.** Matching Ahrefs feature lists is a treadmill.
- **Not a black-hat tool.** Public APIs, published quotas, your own OAuth grants. No SERP scraping, no proxy rotation. One exception: the free `/tools` pages run a Google `site:` search through DataForSEO, so a visitor gets an answer before signup. Each answer says it is an estimate and offers Google's own URL Inspection verdict through a Search Console connect.

## Where the work happens

The engine is gscdump. This app is a consumer of its public v1 protocol, the same contract any partner calls, with no private surface.

That boundary is the main design constraint. When a capability could live in either place, it belongs in gscdump, because gscdump's vision is explicit that nothing chargeable may sit at the thin-proxy layer. What is left here is the part gscdump deliberately will not build: a single-purpose interface for someone who does not want to learn a query language.

- **gscdump** owns sync, retention, the archive, indexing inspection, sitemaps, submission, the MCP server, and the protocol.
- **request-indexing** owns the job-to-be-done: one question answered well, for the person who owns the pages, on a screen or through their agent.

## Pricing

Free, with a Free allowance on each account. gscdump sets the allowance and enforces it, the same numbers it gives its own Hosted accounts. This app shows the allowance and its refusals in its own words, and keeps no cap of its own.

Paid usage past the Free allowance comes later. When it does, Request Indexing collects the payment with its own billing, under its own brand, and gscdump keeps the Meters. gscdump.com ADR-0014 records the split.

## Who it is for

The person who published a page and wants it found. In practice: non-technical site owners who asked Google to index a page, saw nothing happen, and now want the reason. Most run one Site, often a blog, a small business, or a client's Site, and do not want another dashboard with a query builder in it. Most arrive from Google Search or ChatGPT referrals, and most search clicks come from outside the US. `MARKETING.md` holds the evidence and the test that could change this.

Two tiers: the one-Site owner comes in free, and the operator with several Sites, who wants indexing to run automatically every month, pays past the Free allowance.

Onboarding starts at Connect Google, then Connect Sites, and lands on the First Site report with saved Google verdicts. Agent setup through `gscdump`'s shared MCP server (Claude, ChatGPT, Gemini, or a coding agent) stays available on the Developers page after setup. Request Indexing builds no separate MCP server, CLI, or agent directory listing of its own.

## Stakes

The indexing category today is submission-only tools that ping engines from a landing page with no observability behind them. The version worth building keeps the record: what you submitted, what happened, and what changed, on an engine that is open and a protocol you could build your own client against.

---

Visual identity: [DESIGN.md](./DESIGN.md).

## License

[MIT](./LICENSE) Harlan Wilton
