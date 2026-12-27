import { GscdumpV1Error } from '@gscdump/sdk/v1'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  listSiteIndexingUrls: vi.fn(),
  showErrorToast: vi.fn(),
}))

vi.mock('@gscdump/sdk/v1', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@gscdump/sdk/v1')>()
  return {
    ...actual,
    createGscdumpV1Client: () => ({
      listSiteIndexingUrls: mocks.listSiteIndexingUrls,
    }),
  }
})
vi.mock('../../utils/gscdump-toast', () => ({
  showGscdumpErrorToast: mocks.showErrorToast,
}))

const { useProGscdump } = await import('./useProGscdump')

beforeEach(() => {
  mocks.listSiteIndexingUrls.mockReset()
  mocks.showErrorToast.mockReset()
})

describe('useProGscdump aborted request toast suppression', () => {
  it('suppresses error toasts when a superseded search is aborted', async () => {
    const controller = new AbortController()
    const abortError = new DOMException('Request aborted', 'AbortError')
    controller.abort(abortError)
    mocks.listSiteIndexingUrls.mockRejectedValueOnce(abortError)

    const client = useProGscdump()
    await expect(
      client.listSiteIndexingUrls({ params: { siteId: 's_clinic' }, query: { search: 'disc' } }, false, { signal: controller.signal }),
    ).rejects.toThrow()

    expect(mocks.showErrorToast).not.toHaveBeenCalled()
  })

  it('suppresses error toasts when gscdump SDK wraps cancellation as code aborted', async () => {
    const aborted = new GscdumpV1Error({
      code: 'aborted',
      message: 'Request aborted',
      retryable: false,
      details: {},
    })
    mocks.listSiteIndexingUrls.mockRejectedValueOnce(aborted)

    const client = useProGscdump()
    await expect(
      client.listSiteIndexingUrls({ params: { siteId: 's_clinic' }, query: { search: 'disc' } }, false),
    ).rejects.toThrow()

    expect(mocks.showErrorToast).not.toHaveBeenCalled()
  })

  it('still shows an error toast for genuine indexing request failures', async () => {
    mocks.listSiteIndexingUrls.mockRejectedValueOnce(new GscdumpV1Error({
      code: 'internal_error',
      status: 500,
      message: 'Upstream failed',
      retryable: true,
      details: {},
    }))

    const client = useProGscdump()
    await expect(
      client.listSiteIndexingUrls({ params: { siteId: 's_clinic' }, query: { search: 'disc' } }, false),
    ).rejects.toThrow()

    expect(mocks.showErrorToast).toHaveBeenCalledTimes(1)
  })
})
