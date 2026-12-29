import type { EntityRef } from '@nuxtseo/design-system/app/shared/entity-ref'
import type { LocationQuery, RouteLocationNormalized, RouteLocationRaw } from 'vue-router'
import {
  parseSheetParam,
  sameEntityRef,
  SHEET_PARAM,
  SHEET_PARAMS,
  SHEET_STACK_MAX,
  sheetParamValue,
  withoutSheet,
} from '@nuxtseo/design-system/app/shared/entity-ref'

const SITE_SCOPE = /^\/pro\/dashboard\/sites\/[^/]+(?=\/|$)/

function sameValue(a: LocationQuery[string] | undefined, b: LocationQuery[string] | undefined): boolean {
  const norm = (value: LocationQuery[string] | undefined) => JSON.stringify(value === '' || value == null ? null : value)
  return norm(a) === norm(b)
}

function sameQuery(a: LocationQuery, b: LocationQuery): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  for (const key of keys) {
    if (JSON.stringify(a[key] ?? null) !== JSON.stringify(b[key] ?? null))
      return false
  }
  return true
}

/**
 * Open an Entity sheet link in place over the current Site page instead of
 * leaving it, mirroring `nuxtseo.com`'s `entity-sheet-route.ts`.
 *
 * A link clicked while a sheet is already open stacks on top as a drill frame.
 * Returns `null` when the navigation should proceed normally (no sheet param,
 * initial load, cross-Site navigation, same active record, or changed filters).
 */
export function inPlaceSheetLocation(
  to: RouteLocationNormalized,
  from: RouteLocationNormalized,
  marks: { marked: number, drills: number },
): RouteLocationRaw | null {
  const sheet = to.query[SHEET_PARAM]
  if (sheet == null || !from.matched.length)
    return null
  const toSite = to.path.match(SITE_SCOPE)?.[0]
  if (!toSite || toSite !== from.path.match(SITE_SCOPE)?.[0])
    return null
  if (JSON.stringify(sheet) === JSON.stringify(from.query[SHEET_PARAM] ?? null))
    return null
  const open = parseSheetParam(from.query[SHEET_PARAM])
  const target = parseSheetParam(sheet).at(-1)
  if (open.length && sameEntityRef(open.at(-1), target))
    return null
  if (to.path === from.path && sameQuery(withoutSheet(to.query), withoutSheet(from.query)))
    return null
  for (const [key, value] of Object.entries(withoutSheet(to.query))) {
    if (!sameValue(value, from.query[key]))
      return null
  }
  const sheetQuery: LocationQuery = {}
  for (const key of SHEET_PARAMS) {
    if (to.query[key] != null)
      sheetQuery[key] = to.query[key]
  }
  const drill = open.length > 0 && !!target
  if (drill)
    sheetQuery[SHEET_PARAM] = sheetParamValue([...open, target].slice(-SHEET_STACK_MAX))
  return {
    path: from.path,
    query: { ...withoutSheet(from.query), ...sheetQuery },
    hash: from.hash,
    state: drill
      ? { entitySheet: marks.marked + 1, entitySheetDrills: marks.drills + 1 }
      : { entitySheet: marks.marked + 1 },
  }
}

/** Full-page report route for the active sheet entity (`o` shortcut / footer link). */
export function entitySheetSurfaceRoute(
  siteId: string,
  entity: EntityRef,
): { label: string, to: string } | null {
  if (!siteId || !entity.key)
    return null
  if (entity.kind === 'page') {
    return {
      label: 'Open Page report',
      to: `/pro/dashboard/sites/${encodeURIComponent(siteId)}/search-console/pages/${encodeURIComponent(entity.key)}`,
    }
  }
  return {
    label: 'Open Query report',
    to: `/pro/dashboard/sites/${encodeURIComponent(siteId)}/search-console/queries/${encodeURIComponent(entity.key)}`,
  }
}

export interface StoredInvestigationRecord {
  url: string
  issueType: string
  status: string
  note: string | null
  investigatedAt?: string | Date | null
}

/**
 * Determine the `issueType` key stored in `indexing_investigations` for a URL.
 * Prefers the saved URL Inspection issue type; falls back to `'general'` when
 * no specific issue is recorded on the inspection.
 */
export function resolveInvestigationIssueType(
  inspection: { issueType?: string | null } | null | undefined,
): string {
  const issueType = inspection?.issueType?.trim()
  return issueType || 'general'
}

/**
 * Find the local status/note record for a URL from a Site's `indexing_investigations`
 * list. Prefers an exact `(url, issueType)` match, then falls back to any record
 * saved for that URL so previously saved notes stay visible even if Google's
 * issue classification changes.
 */
export function findMatchingInvestigation(
  records: readonly StoredInvestigationRecord[],
  url: string,
  preferredIssueType: string,
): StoredInvestigationRecord | null {
  if (!url)
    return null
  const exact = records.find(row => row.url === url && row.issueType === preferredIssueType)
  if (exact)
    return exact
  return records.find(row => row.url === url) ?? null
}

/**
 * Match an exact URL Inspection row from a list response without treating a
 * different spelling (e.g. another path sharing a prefix) as this URL's answer.
 */
export function matchExactInspectionUrl<T extends { url: string }>(
  rows: readonly T[],
  targetUrl: string,
): T | null {
  if (!targetUrl)
    return null
  return rows.find(row => row.url === targetUrl) ?? null
}
