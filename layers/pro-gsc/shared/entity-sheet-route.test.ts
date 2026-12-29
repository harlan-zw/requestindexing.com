import type { RouteLocationNormalized } from 'vue-router'
import { describe, expect, it } from 'vitest'
import {
  entitySheetSurfaceRoute,
  findMatchingInvestigation,
  inPlaceSheetLocation,
  matchExactInspectionUrl,
  resolveInvestigationIssueType,
} from './entity-sheet-route'

function route(path: string, query: Record<string, string | string[]> = {}, hash = '', matched = true): RouteLocationNormalized {
  return {
    path,
    fullPath: path,
    query,
    hash,
    matched: matched ? [{} as never] : [],
  } as unknown as RouteLocationNormalized
}

describe('inPlaceSheetLocation', () => {
  it('opens a same-Site sheet link over the current page without leaving it', () => {
    const from = route('/pro/dashboard/sites/s_abc/indexing/urls', { status: 'not_indexed' })
    const to = route('/pro/dashboard/sites/s_abc/search-console/pages', { sheet: 'page:https://example.com/pricing' })

    expect(inPlaceSheetLocation(to, from, { marked: 0, drills: 0 })).toEqual({
      path: '/pro/dashboard/sites/s_abc/indexing/urls',
      query: { status: 'not_indexed', sheet: 'page:https://example.com/pricing' },
      hash: '',
      state: { entitySheet: 1 },
    })
  })

  it('drills on top of an already open sheet and increments drill marks', () => {
    const from = route('/pro/dashboard/sites/s_abc/indexing/urls', { sheet: 'page:https://example.com/pricing' })
    const to = route('/pro/dashboard/sites/s_abc/search-console/queries', { sheet: 'query:pricing', rawQuery: '1' })

    expect(inPlaceSheetLocation(to, from, { marked: 1, drills: 0 })).toEqual({
      path: '/pro/dashboard/sites/s_abc/indexing/urls',
      query: {
        sheet: ['page:https://example.com/pricing', 'query:pricing'],
        rawQuery: '1',
      },
      hash: '',
      state: { entitySheet: 2, entitySheetDrills: 1 },
    })
  })

  it('lets cross-Site, non-sheet, or same-record navigations pass through', () => {
    const from = route('/pro/dashboard/sites/s_abc/indexing/urls', { sheet: 'page:https://example.com/a' })
    expect(inPlaceSheetLocation(route('/pro/dashboard/sites/s_other/search-console/pages', { sheet: 'page:https://other.com/' }), from, { marked: 1, drills: 0 })).toBeNull()
    expect(inPlaceSheetLocation(route('/pro/dashboard/sites/s_abc/search-console/pages'), from, { marked: 1, drills: 0 })).toBeNull()
    expect(inPlaceSheetLocation(route('/pro/dashboard/sites/s_abc/search-console/pages', { sheet: 'page:https://example.com/a' }), from, { marked: 1, drills: 0 })).toBeNull()
  })
})

describe('entitySheetSurfaceRoute', () => {
  it('builds full-page Search Console detail links for page and query refs', () => {
    expect(entitySheetSurfaceRoute('s_abc', { kind: 'page', key: 'https://example.com/docs/a' })).toEqual({
      label: 'Open Page report',
      to: '/pro/dashboard/sites/s_abc/search-console/pages/https%3A%2F%2Fexample.com%2Fdocs%2Fa',
    })
    expect(entitySheetSurfaceRoute('s_abc', { kind: 'query', key: 'nuxt seo' })).toEqual({
      label: 'Open Query report',
      to: '/pro/dashboard/sites/s_abc/search-console/queries/nuxt%20seo',
    })
    expect(entitySheetSurfaceRoute('', { kind: 'query', key: 'nuxt' })).toBeNull()
  })
})

describe('investigation & inspection match helpers', () => {
  it('resolves issueType from inspection or falls back to general', () => {
    expect(resolveInvestigationIssueType({ issueType: 'crawled_not_indexed' })).toBe('crawled_not_indexed')
    expect(resolveInvestigationIssueType({ issueType: '  ' })).toBe('general')
    expect(resolveInvestigationIssueType(null)).toBe('general')
  })

  it('prefers exact (url, issueType) match and falls back to same-URL record', () => {
    const rows = [
      { url: 'https://example.com/a', issueType: 'general', status: 'monitoring', note: 'watching' },
      { url: 'https://example.com/a', issueType: 'soft_404', status: 'fixed', note: 'updated copy' },
    ]
    expect(findMatchingInvestigation(rows, 'https://example.com/a', 'soft_404')?.status).toBe('fixed')
    expect(findMatchingInvestigation(rows, 'https://example.com/a', 'crawled_not_indexed')?.status).toBe('monitoring')
    expect(findMatchingInvestigation(rows, 'https://example.com/missing', 'general')).toBeNull()
  })

  it('matches only the exact inspected URL, never a prefix neighbor', () => {
    const rows = [
      { url: 'https://example.com/blog/post-2' },
      { url: 'https://example.com/blog/post' },
    ]
    expect(matchExactInspectionUrl(rows, 'https://example.com/blog/post')?.url).toBe('https://example.com/blog/post')
    expect(matchExactInspectionUrl(rows, 'https://example.com/blog/post/')).toBeNull()
  })
})
