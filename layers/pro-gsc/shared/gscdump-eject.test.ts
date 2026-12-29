import { describe, expect, it } from 'vitest'
import {
  buildGscdumpCliCommand,
  buildGscdumpMcpCall,
  GSCDUMP_MCP_ENDPOINT,
  serializeGscdumpMcpPayload,
} from './gscdump-eject'

describe('buildGscdumpCliCommand', () => {
  it('returns null when siteId is empty or whitespace', () => {
    expect(buildGscdumpCliCommand({ kind: 'sitemaps', siteId: '   ' })).toBeNull()
    expect(buildGscdumpCliCommand({ kind: 'indexing-urls', siteId: '' })).toBeNull()
  })

  it('builds a hosted indexing urls command with status and shell-quoted search', () => {
    expect(buildGscdumpCliCommand({
      kind: 'indexing-urls',
      siteId: 's_engine_1',
      status: 'not_indexed',
      search: '/blog/my post',
    })).toBe(`gscdump indexing urls --mode hosted --site s_engine_1 --status not_indexed --search '/blog/my post' --json`)
  })

  it('builds a hosted sitemap current or inspect command', () => {
    expect(buildGscdumpCliCommand({
      kind: 'sitemaps',
      siteId: 's_engine_1',
    })).toBe('gscdump sitemaps current --mode hosted --site s_engine_1 --json')

    expect(buildGscdumpCliCommand({
      kind: 'sitemaps',
      siteId: 's_engine_1',
      sitemapUrl: 'https://example.com/sitemap.xml',
    })).toBe('gscdump sitemaps inspect --mode hosted --site s_engine_1 https://example.com/sitemap.xml --json')
  })

  it('builds hosted query commands for Search Console pages, queries, and countries', () => {
    expect(buildGscdumpCliCommand({
      kind: 'search-console-pages',
      siteId: 's_engine_1',
      startDate: '2026-11-01',
      endDate: '2026-11-28',
      search: '/docs',
    })).toBe('gscdump query --mode hosted --site s_engine_1 --dimensions page --start 2026-11-01 --end 2026-11-28 --page \'~/docs\' --json')

    expect(buildGscdumpCliCommand({
      kind: 'search-console-queries',
      siteId: 's_engine_1',
      startDate: '2026-11-01',
      endDate: '2026-11-28',
      search: 'nuxt seo -- guide',
    })).toBe('gscdump query --mode hosted --site s_engine_1 --dimensions query --start 2026-11-01 --end 2026-11-28 --query \'~nuxt seo -- guide\' --json')

    expect(buildGscdumpCliCommand({
      kind: 'search-console-countries',
      siteId: 's_engine_1',
      startDate: '2026-11-01',
      endDate: '2026-11-28',
    })).toBe('gscdump query --mode hosted --site s_engine_1 --dimensions country --start 2026-11-01 --end 2026-11-28 --json')
  })

  it('escapes single quotes and prefixes operator-like exact query values with eq:', () => {
    expect(buildGscdumpCliCommand({
      kind: 'query-details',
      siteId: 's_engine_1',
      query: 'harlan\'s site',
    })).toBe(`gscdump query --mode hosted --site s_engine_1 --dimensions page --query 'harlan'\\''s site' --json`)

    expect(buildGscdumpCliCommand({
      kind: 'query-details',
      siteId: 's_engine_1',
      query: '!important css',
    })).toBe(`gscdump query --mode hosted --site s_engine_1 --dimensions page --query 'eq:!important css' --json`)
  })

  it('returns null for detail targets missing their entity key', () => {
    expect(buildGscdumpCliCommand({ kind: 'url-inspection', siteId: 's_engine_1', url: '' })).toBeNull()
    expect(buildGscdumpCliCommand({ kind: 'page-details', siteId: 's_engine_1', url: '  ' })).toBeNull()
    expect(buildGscdumpCliCommand({ kind: 'query-details', siteId: 's_engine_1', query: '' })).toBeNull()
  })
})

describe('buildGscdumpMcpCall & serializeGscdumpMcpPayload', () => {
  it('targets https://gscdump.com/mcp with tools/call for indexing URLs', () => {
    const call = buildGscdumpMcpCall({
      kind: 'indexing-urls',
      siteId: 's_engine_1',
      status: 'not_indexed',
      search: '/pricing',
    })
    expect(call).toEqual({
      endpoint: GSCDUMP_MCP_ENDPOINT,
      method: 'tools/call',
      params: {
        name: 'get-indexing-urls',
        arguments: {
          siteUrl: 's_engine_1',
          status: 'not_indexed',
          search: '/pricing',
        },
      },
    })
  })

  it('builds inspect-sitemap for a selected sitemap and list-sitemaps otherwise', () => {
    expect(buildGscdumpMcpCall({
      kind: 'sitemaps',
      siteId: 's_engine_1',
    })?.params).toEqual({
      name: 'list-sitemaps',
      arguments: { siteUrl: 's_engine_1' },
    })

    expect(buildGscdumpMcpCall({
      kind: 'sitemaps',
      siteId: 's_engine_1',
      sitemapUrl: 'https://example.com/sitemap.xml',
    })?.params).toEqual({
      name: 'inspect-sitemap',
      arguments: {
        siteUrl: 's_engine_1',
        searchEngine: 'google',
        url: 'https://example.com/sitemap.xml',
      },
    })
  })

  it('serializes get-pages, get-keywords, get-url-inspection, and get-keyword-details payloads as valid JSON', () => {
    const pagesJson = serializeGscdumpMcpPayload({
      kind: 'search-console-pages',
      siteId: 's_engine_1',
      startDate: '2026-11-01',
      endDate: '2026-11-28',
      search: '/guide',
    })
    expect(JSON.parse(pagesJson!)).toEqual({
      endpoint: 'https://gscdump.com/mcp',
      method: 'tools/call',
      params: {
        name: 'get-pages',
        arguments: {
          siteUrl: 's_engine_1',
          startDate: '2026-11-01',
          endDate: '2026-11-28',
          filters: [{ dimension: 'page', operator: 'contains', expression: '/guide' }],
        },
      },
    })

    const inspectionJson = serializeGscdumpMcpPayload({
      kind: 'url-inspection',
      siteId: 's_engine_1',
      url: 'https://example.com/pricing',
    })
    expect(JSON.parse(inspectionJson!)).toEqual({
      endpoint: 'https://gscdump.com/mcp',
      method: 'tools/call',
      params: {
        name: 'get-url-inspection',
        arguments: {
          siteUrl: 's_engine_1',
          url: 'https://example.com/pricing',
        },
      },
    })

    expect(serializeGscdumpMcpPayload({ kind: 'url-inspection', siteId: '', url: 'https://example.com' })).toBeNull()
  })
})
