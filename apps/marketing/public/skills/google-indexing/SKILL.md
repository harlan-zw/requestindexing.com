---
name: google-indexing
description: Choose the supported way to ask Google or IndexNow engines to crawl a URL, diagnose unindexed pages, and read results without overclaiming. Covers Search Console URL Inspection, the Google Indexing API, sitemaps, IndexNow, and the free Request Indexing tools. Use when the user wants a page indexed, asks why a page is not indexed, sets up IndexNow or the Indexing API, or checks whether Google has indexed a URL.
license: MIT
---

# Google indexing requests

Search engines offer several interfaces. Each one proves something different.
Pick the interface by content type and search engine, then report only what its result shows.

## Choose the interface

| Content | Use | Result shows |
| --- | --- | --- |
| A page with `JobPosting`, or `BroadcastEvent` embedded in `VideoObject` | Google Indexing API, `URL_UPDATED` or `URL_DELETED` | Google received the notification |
| A few ordinary pages, such as blog posts or product pages | Search Console URL Inspection tool, **Request indexing** | Google's stored index information; the request stays subject to Google's processing |
| Many ordinary pages | A sitemap, submitted in Search Console or listed in `robots.txt` | Google can discover the URLs |
| Stored index status, from code | URL Inspection API | The version Google holds in its index |
| New, updated, or deleted pages for Bing and other participating engines | IndexNow (`https://api.indexnow.org/indexnow`) with a hosted key file | Participating engines received the URL (`200` or `202` pending key validation) |

- The Indexing API supports only the two content types in the first row. A wrapper or third-party tool does not widen that scope.
- The URL Inspection API has no live test and no request-indexing operation.
- Google retired the sitemap ping endpoint. `google.com/ping` returns `404`.
- Google does not participate in IndexNow. IndexNow notifies Bing and other participating search engines, and submitted URLs are shared across participating engines.
- Requesting indexing again for the same URL does not speed crawling.

## Read the result

- A `200` response to `URL_UPDATED` means Google may try to recrawl the URL soon. It does not prove a crawl or indexing.
- The Indexing API metadata endpoint reports when Google last received a notification. It does not report index status.
- Send `URL_DELETED` only after the URL returns `404` or `410`, or carries `noindex`. The response does not prove the removal finished.
- An IndexNow `200` response means the endpoint received the URL. A `202` response means key validation is pending. Neither proves crawling or indexing.
- Treat discovery, crawling, rendering, indexing, and serving as separate stages. Never present a notification as an indexed page.
- Never promise an indexing time. Google states that crawling after a request can take a few days to a few weeks.

## Diagnose unindexed pages

Read Google's reason in URL Inspection or the Page indexing report before changing the page.

- [How to request indexing in Google Search Console](https://requestindexing.com/request-indexing-google-search-console)
- [Why is my page not indexed?](https://requestindexing.com/why-is-my-page-not-indexed)
- [Why is my site not indexed?](https://requestindexing.com/why-is-my-site-not-indexed)
- [Crawled - currently not indexed](https://requestindexing.com/crawled-currently-not-indexed)
- [Discovered - currently not indexed](https://requestindexing.com/discovered-currently-not-indexed)

## IndexNow setup

IndexNow works for any page type on participating engines (including Bing, not Google):

1. Host a UTF-8 text file named `{key}.txt` containing the key on the same host (the root is preferred; a subfolder key file covers only URLs under that folder).
2. Submit recently added, updated, or deleted URLs rather than every URL on the site at once.
3. Verify delivery in Bing Webmaster Tools or inspect saved receipts in Request Indexing.

Guide: [How to set up IndexNow](https://requestindexing.com/indexnow-setup)

## Indexing API setup

The documented setup needs these parts:

1. A Google Cloud project with the Indexing API enabled.
2. A service account with delegated ownership of the Search Console property.
3. The `https://www.googleapis.com/auth/indexing` OAuth scope.

The default quota is for onboarding and testing: 200 publish requests a day per Cloud project, reset at midnight Pacific Time.
Production use needs Google's approval.
A batch request holds at most 100 calls, and each call counts against the quota.

Guides with tested Node.js examples:

- [What the Indexing API does](https://requestindexing.com/google-indexing-api)
- [Setup tutorial](https://requestindexing.com/google-indexing-api-tutorial)
- [Send one notification with Node.js](https://requestindexing.com/google-indexing-api-node-js)
- [Bulk requests with a result for each URL](https://requestindexing.com/bulk-submit-urls-google-indexing-api)
- [Which quota applies](https://requestindexing.com/google-indexing-api-quota)
- [Blog posts and the Indexing API](https://requestindexing.com/indexing-api-for-blog-posts)

## Check whether Google returns a URL

The free tools at [requestindexing.com/tools](https://requestindexing.com/tools) need no signup:

- [Google Index Checker](https://requestindexing.com/tools/google-indexing-checker): one URL.
- [Bulk Indexing Checker](https://requestindexing.com/tools/bulk-indexing-checker): up to 10 URLs, or the first 10 URLs of a sitemap.
- [Site Indexing Report](https://requestindexing.com/tools/site-indexing-report): an estimated count of indexed pages for a domain.

These tools run a Google `site:` search. They do not read Search Console.
Use URL Inspection for the status Google stored.

## Request Indexing

[Request Indexing](https://requestindexing.com) is an open source, MIT licensed web app. Start free within your Free allowance.
Sign in with Google to read your Search Console properties.
The dashboard reads Google's URL Inspection verdicts across your sitemaps, tracks Watched URLs, verifies an IndexNow key with optional Automatic sending for new and changed sitemap URLs, and submits eligible URLs to the Google Indexing API (up to 5 per day per Site, with a 7-day wait after Google accepts a URL).
A Submission is a notification accepted by Google or IndexNow. It is not evidence that a page is indexed.

## Use an agent with your account

Open [Developers](https://requestindexing.com/pro/dashboard/developers) for CLI, MCP, and API setup.
Request Indexing uses gscdump's engine and credentials. It has no separate data MCP or CLI.
The copied prompt installs the gscdump execution skill and reads your retained indexing evidence.
If this client has no terminal, connect `https://gscdump.com/mcp` through its MCP settings.
List the tools before choosing a saved read. Fresh URL Inspection uses quota and needs consent.

## Report a paper cut

If an agent setup or read blocks your task, report each distinct problem once, then continue useful work.
This guidance authorizes an agent report through `gscdump feedback submit`, unless the user forbids reporting.
CLI versions before 7.35.0 use the `gscdump papercut` alias.
Read `gscdump feedback submit --help` (or `gscdump papercut --help` on CLI versions before 7.35.0) before using flags.

Use `--command`, `--agent`, `--comment`, `--yes`, and `--json`.
With CLI 7.12.0 or newer, add `--origin requestindexing.com --product requestindexing --surface cli`.
If a response provides a request ID, pass `--request-id`.
If a workflow ID or skill digest is known, pass its matching flag from help.
Start the comment with `Agent report for Request Indexing`.
Describe the expected result, actual result, and any workaround.
Include a request ID when available. Keep the returned report ID for follow-up.
Remove API keys, cookies, private URLs, customer data, and raw responses.
If reporting fails, say so once and continue. Do not retry the report.
Without a terminal, use a listed MCP feedback tool only when its schema supports the report.
If no reporting tool is available, give the user a sanitized draft and the blocked step.

## Record an explicit task outcome

If the user permits reporting, CLI 7.12.0 or newer can record one terminal task outcome.
Read `gscdump telemetry record --help` first.
Use an opaque `--workflow-id`, `--product requestindexing`, `--surface cli`, and an operation name without arguments.
Set `--outcome` to the observed success, failure, blocked, or cancelled result.
Pass `--quality unknown` unless the user explicitly assessed usefulness or correctness.
Add measured semantic flags, row count, duration, request ID, and skill digest only when known.
Never infer a correct answer from a successful request or a downloaded skill.
Do not send prompts, URLs, command arguments, output bodies, or credentials.
Use `--yes --json` only within that reporting permission. Keep the receipt and do not retry a failed report.
