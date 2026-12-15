---
title: "Google Indexing API Quotas: Which Limit Applies?"
description: "Check project quotas, Pacific Time resets, approval requirements, and per-request errors without confusing Google's limits with a tool's own limit."
navigation:
  order: 9
  icon: i-heroicons-chart-bar
icon: i-heroicons-chart-bar
publishedAt: "2026-03-04"
updatedAt: "2026-11-27"
readTime: "4 min"
keywords:
  - google indexing api quota
  - indexing api rate limit
  - indexing api 429 error
  - indexing api quota increase
---

The Google Indexing API's default publish quota is **200 requests per day per Google Cloud project**, shared across the websites using that project. Google describes this default as onboarding and testing capacity, and requires additional approval for usage and resource provisioning. [Check Google's current quota documentation](https://developers.google.com/search/apis/indexing-api/v3/quota-pricing).

These limits apply to the Indexing API. They do not describe Search Console's manual request-indexing quota or a third-party tool's plan. The URL Inspection API, which reads index status, has [its own quota, per property and per project](https://gscdump.com/learn-google-search-console/api/rate-limits?utm_source=requestindexing&utm_medium=docs&utm_campaign=google-indexing-api-quota#url-inspection-has-a-different-allowance).

## The default project limits

| Limit | Default | Scope |
| --- | --- | --- |
| Publish requests | 200 per day | Combined `URL_UPDATED` and `URL_DELETED` calls |
| Metadata requests | 180 per minute | Notification metadata calls |
| All requests | 380 per minute | Combined API requests |

The daily quota resets at midnight Pacific Time. Use that time zone rather than a fixed UTC offset, because daylight saving changes the offset. A scheduler resetting at midnight UTC does not follow the same boundary. These defaults and reset rules come from [Google's quota page](https://developers.google.com/search/apis/indexing-api/v3/quota-pricing); check your project's actual quota before running a job.

## Ten URLs still need ten requests

If you put ten notifications in one multipart HTTP batch, they count as ten API requests. Batching saves HTTP connections. Your publish quota stays the same. Google documents this in its [batch request guidance](https://developers.google.com/search/apis/indexing-api/v3/using-api).

If you have less remaining quota than the batch needs, do not assume the first URLs in your list will succeed. Inspect every inner response. The [bulk submission guide](/bulk-submit-urls-google-indexing-api) shows how to retain individual results. An accepted notification does not show whether Google indexed the page. To check up to 10 of those URLs later, use the [Bulk Indexing Checker](/tools/bulk-indexing-checker). It runs a Google `site:` search for each URL, so each result is an estimate.

## Diagnose the returned error

Read the HTTP status, structured reason, and message together; the [Node.js example](/google-indexing-api-node-js) prints all three for a failed request. A `403` can concern ownership or quota, and a `429` alone does not identify which limit you reached. Start with Google's [core errors reference](https://developers.google.com/search/apis/indexing-api/v3/core-errors).

- If access is missing, check the service account and property ownership from the [setup tutorial](/google-indexing-api-tutorial).
- If a short-term limit is exhausted, reduce the request rate and follow the returned retry guidance.
- If daily quota is exhausted, stop the job until quota is available. Rapid retries cannot create more daily quota.

The sources checked here establish no charging rule for every possible failure, so do not build quota accounting on an assumed one. Check actual usage in Google Cloud.

## Request approval instead of adding projects

Use the approval form linked from [Google's quota page](https://developers.google.com/search/apis/indexing-api/v3/quota-pricing). The API remains limited to eligible job and livestream pages. Google warns that attempts to exceed quotas through multiple accounts or other means may result in access being revoked. See the [quickstart](https://developers.google.com/search/apis/indexing-api/v3/quickstart).

## A tool can impose another limit

Request Indexing lets each Site send 5 Submissions a day. After Google accepts a URL, you can submit that URL again after 7 days. That app policy is separate from Google's project quota, and it does not promise that Google accepts every Submission. [Inspect the policy at the reviewed revision](https://github.com/harlan-zw/requestindexing.com/blob/35342bb3b7afdbac9ffb445e2a0a8d1bacfa36e1/layers/indexing/app/pages/pro/dashboard/sites/%5Bid%5D/indexing/submit.vue).

Any other tool can add a limit of its own. When you [compare Request Indexing with Indexly](/comparisons/vs-indexly), check each tool's limit and Google's project quota together.

A script's local counter only knows about its own run. If several processes share a project, they need shared accounting; restarting a script does not reset Google's quota.

*Correction, 15 September 2026: Removed unverified rules about failed-request charging and which batch items succeed. The default allowance is now explicitly scoped to onboarding and testing.*
