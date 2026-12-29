// Shared gscdump contracts used by server and client adapters.

import type {
  PartnerLifecycleResponse as ContractsPartnerLifecycleResponse,
  PartnerLifecycleSite as ContractsPartnerLifecycleSite,
} from '@gscdump/contracts'
import type { PartnerUserLifecycleV1Response } from '@gscdump/contracts/v1'

export type {
  GscComparisonFilter,
  GscdumpAvailableSite,
  GscdumpCanonicalMismatchesResponse,
  GscdumpDataDetailResponse,
  GscdumpDataResponse,
  GscdumpDataRow,
  GscdumpIndexingDiagnosticsResponse,
  GscdumpIndexingResponse,
  GscdumpIndexingUrl,
  GscdumpIndexingUrlsResponse,
  IndexingInspectRateLimited as GscdumpInspectRateLimited,
  IndexingInspectResponse as GscdumpInspectResponse,
  IndexingInspectResult as GscdumpInspectResult,
  GscdumpMeta,
  GscdumpPerSitemapHistoryEntry,
  GscdumpSitemap,
  GscdumpSitemapChangesResponse,
  GscdumpSitemapHistory,
  GscdumpSitemapsResponse,
  GscdumpSiteRegistration,
  GscdumpSyncStatusResponse,
  GscdumpTotals,
  GscdumpUserRegistration,
  GscdumpUserSite,
  GscdumpUserStatus,
  GscdumpUserTokenUpdate,
  IndexingUrlsParams,
  PartnerLifecycleAccount,
} from '@gscdump/contracts'

// The v1 wire schema widens `dataStates` reason/gap/fault strings for forward compatibility.
export type PartnerLifecycleSite = Omit<ContractsPartnerLifecycleSite, 'dataStates'> & {
  dataStates?: PartnerUserLifecycleV1Response['data']['sites'][number]['dataStates']
}

export type PartnerLifecycleResponse = Omit<ContractsPartnerLifecycleResponse, 'sites'> & {
  sites: PartnerLifecycleSite[]
}

// The v1 report contract intentionally accepts additive BuilderState fields.
export type BuilderState = import('gscdump/query').BuilderState & Record<string, unknown>
export type { Dimension, Filter, Metric } from 'gscdump/query'
