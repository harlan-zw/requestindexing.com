import type { InspectionStageCounts, InspectionStageRow, UnavailableInspectionStages } from '@gscdump/sdk/indexing'
import { countInspectionStages } from '@gscdump/sdk/indexing'
import { z } from 'zod'

const diagnosticsStagesSchema = z.object({
  inspected: z.number().finite().nonnegative(),
  crawled: z.number().finite().nonnegative(),
  indexable: z.number().finite().nonnegative(),
  indexed: z.number().finite().nonnegative(),
})

export interface ResolveInspectionStagesInput {
  /** Raw diagnostics response; reads site-wide `stages` when the upstream endpoint supplies them. */
  diagnostics?: { stages?: unknown } | null
  urlsResponse?: {
    urls: ReadonlyArray<InspectionStageRow>
    pagination: {
      total: number
      hasMore: boolean
    }
  } | null
  inspectedCount: number
}

/**
 * Resolve site-wide 4-stage inspection counts for the Overview funnel.
 * Prefers aggregate `stages` from `/indexing/diagnostics` when present (so
 * sites with >500 inspected URLs render the full funnel without paging rows),
 * and falls back to counting the loaded URL rows when the full set fits in one
 * page.
 */
export function resolveInspectionStages(input: ResolveInspectionStagesInput): InspectionStageCounts {
  const parsed = diagnosticsStagesSchema.safeParse(input.diagnostics?.stages)
  if (parsed.success) {
    return {
      _tag: 'available',
      inspected: Math.round(parsed.data.inspected),
      crawled: Math.round(parsed.data.crawled),
      indexable: Math.round(parsed.data.indexable),
      indexed: Math.round(parsed.data.indexed),
    }
  }

  if (!input.urlsResponse)
    return { _tag: 'unavailable', reason: 'partial_rows' }

  return countInspectionStages({
    urls: input.urlsResponse.urls,
    pagination: input.urlsResponse.pagination,
    inspectedCount: input.inspectedCount,
  })
}

export function describeUnavailableInspectionStages(input: {
  reason: UnavailableInspectionStages['reason']
  urlsStatus: string
  urlsError: unknown
}): string {
  if (input.urlsStatus === 'pending' || input.urlsStatus === 'idle')
    return 'Building the stage breakdown from URL Inspection results.'
  if (input.urlsError)
    return 'The stage breakdown could not load. Refresh the page to try again.'
  if (input.reason === 'partial_rows')
    return 'Stage breakdown is waiting for a site-wide summary.'
  return 'Stage breakdown is updating to match the latest summary.'
}
