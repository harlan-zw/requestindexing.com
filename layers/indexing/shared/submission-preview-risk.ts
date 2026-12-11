// The preview guard for IndexNow and Google submissions, with the Team's Sites.
//
// `@nuxtseo/pro-shell` 0.1.38 reads a free host such as `*.github.io` as a
// preview only next to a custom domain in `teamSiteUrls`. Without the owning
// Team's roster that check cannot run, so a free host asks for confirmation
// until the roster is known.

import type { IndexingSubmissionPreviewRisk } from '@nuxtseo/pro-shell/shared/preview-site'
import { assessIndexingSubmissionPreviewRisk, isFreeProductionHost, normalizePreviewHostname } from '@nuxtseo/pro-shell/shared/preview-site'

/**
 * The submission guard for `url`. `teamSiteUrls` are the hosts of the Sites in
 * the Team that owns this Site, or null while that roster is unknown.
 */
export function assessSubmissionPreviewRisk(url: string, teamSiteUrls: readonly string[] | null): IndexingSubmissionPreviewRisk {
  const risk = assessIndexingSubmissionPreviewRisk({ url, teamSiteUrls: teamSiteUrls ?? undefined })
  const host = normalizePreviewHostname(url)
  if (risk.risky || teamSiteUrls !== null || !host || !isFreeProductionHost(host))
    return risk
  const detail = risk.assessment.signals.find(signal => signal.code === 'provider_host')?.detail ?? 'Hosted on a free hosting domain'
  return {
    risky: true,
    severity: 'warn',
    reason: `${detail}. Confirm this is a live production Site before submitting URLs to search engines.`,
    assessment: risk.assessment,
  }
}
