import type { LogSinkEntry } from '~~/shared/logging'
import { GscdumpV1Error } from '@gscdump/sdk/v1'
import { createError } from 'h3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { addLogSink, removeLogSink } from '~~/shared/logging'
import { mockRequestEvent } from '../../../../tests/support/mock-request-event'

vi.hoisted(() => {
  vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
})

const { defineProApiHandler } = await import('./handler')

let entries: LogSinkEntry[] = []
const sink = (entry: LogSinkEntry) => entries.push(entry)

beforeEach(() => {
  entries = []
  addLogSink(sink)
  vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('setResponseHeader', vi.fn())
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  removeLogSink(sink)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function eventWithSignal(signal?: AbortSignal) {
  const event = mockRequestEvent({ url: '/api/pro/sites/s_1/indexing/cohorts/urls', method: 'GET', headers: { host: 'request.test' } })
  if (signal)
    Object.defineProperty(event.req, 'signal', { value: signal, configurable: true })
  return event
}

describe('defineProApiHandler client abort handling', () => {
  it.each([
    ['AbortError DOMException', () => new DOMException('Request aborted', 'AbortError')],
    ['GscdumpV1Error aborted', () => new GscdumpV1Error({ code: 'aborted', message: 'Request aborted', retryable: false, details: {} })],
  ])('returns suppressed 499 without logging handler.unhandled_error when client aborts with %s', async (_label, makeError) => {
    const controller = new AbortController()
    const abortError = makeError()
    controller.abort(abortError)
    const handler = defineProApiHandler(async () => {
      throw abortError
    })

    const caught = await (handler as (event: unknown) => Promise<unknown>)(eventWithSignal(controller.signal)).catch((err: unknown) => err)

    expect(caught).toMatchObject({ statusCode: 499, statusMessage: 'client_closed_request' })
    expect((caught as { __sentry_captured__?: boolean }).__sentry_captured__).toBe(true)
    expect(entries.filter(entry => entry.name === 'handler.unhandled_error')).toEqual([])
  })

  it('still logs handler.unhandled_error and returns 500 for non-abort server failures', async () => {
    const controller = new AbortController()
    const handler = defineProApiHandler(async () => {
      throw new Error('database exploded')
    })

    await expect((handler as (event: unknown) => Promise<unknown>)(eventWithSignal(controller.signal)))
      .rejects
      .toMatchObject({ statusCode: 500, statusMessage: 'internal_error' })
    expect(entries.filter(entry => entry.name === 'handler.unhandled_error')).toHaveLength(1)
  })
})
