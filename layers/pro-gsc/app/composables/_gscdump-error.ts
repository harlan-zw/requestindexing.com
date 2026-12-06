import type { EntitlementRefusal } from '@gscdump/contracts'
import type { PartnerErrorKind } from '@gscdump/sdk/partner-errors'
import { toPartnerError } from '@gscdump/sdk/partner-errors'
import { isGscdumpV1Error } from '@gscdump/sdk/v1'
import { refusalMessage } from '../../shared/entitlement-copy'
import { refusalFromError } from '../../shared/entitlement-refusal'

export type GscdumpErrorCode
  = | 'AUTH'
    | 'PERMISSION'
    | 'NOT_FOUND'
    | 'PROVISIONING'
    | 'HOST_MISMATCH'
    | 'RATE_LIMIT'
    | 'REFUSED'
    | 'SERVER'
    | 'NETWORK'
    | 'VALIDATION'
    | 'UNKNOWN'

interface GscdumpErrorBase {
  message: string
  status?: number
}

export type GscdumpError
  = | (GscdumpErrorBase & { code: 'AUTH' | 'PERMISSION' | 'NOT_FOUND' | 'VALIDATION', retry: false })
    | (GscdumpErrorBase & { code: 'HOST_MISMATCH', expectedHost?: string, registeredHost?: string, retry: false })
    | (GscdumpErrorBase & { code: 'PROVISIONING', reason?: 'coverage-incomplete', retry: false })
    | (GscdumpErrorBase & { code: 'REFUSED', refusal: EntitlementRefusal, retry: false })
    | (GscdumpErrorBase & { code: 'RATE_LIMIT' | 'SERVER' | 'NETWORK' | 'UNKNOWN', retry: true })

function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : null
}

function stringField(record: Record<string, unknown> | null | undefined, key: string): string | undefined {
  const value = record?.[key]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function messageFor(kind: PartnerErrorKind, message: string): string {
  switch (kind) {
    case 'auth':
      return 'Authentication failed. Please reconnect your account.'
    case 'permission':
      return 'Search Console permission is missing. Please reconnect your account.'
    case 'not-found':
      return 'Data not found. The Site may not be synced yet.'
    case 'provisioning':
      return 'Search Console data is still being prepared.'
    case 'rate-limit':
      return 'Rate limited. Please wait a moment and try again.'
    case 'server':
      return 'Server error. Please try again later.'
    case 'network':
      return 'Network error. Check your connection.'
    case 'validation':
      return message || 'Search Console rejected this request.'
    case 'unknown':
      return message || 'An unexpected error occurred.'
  }
}

export function isGscdumpError(error: unknown): error is GscdumpError {
  if (!error || typeof error !== 'object')
    return false
  const value = error as Partial<GscdumpError>
  if (typeof value.message !== 'string')
    return false
  switch (value.code) {
    case 'AUTH':
    case 'PERMISSION':
    case 'NOT_FOUND':
    case 'PROVISIONING':
    case 'HOST_MISMATCH':
    case 'VALIDATION':
      return value.retry === false
    case 'REFUSED':
      return value.retry === false && 'refusal' in value
    case 'RATE_LIMIT':
    case 'SERVER':
    case 'NETWORK':
    case 'UNKNOWN':
      return value.retry === true
    default:
      return false
  }
}

export function parseGscdumpError(error: unknown): GscdumpError {
  if (isGscdumpError(error))
    return error

  if (isGscdumpV1Error(error) && error.status === 409 && error.code === 'invalid_request' && error.details.reason === 'coverage-incomplete') {
    return {
      code: 'PROVISIONING',
      reason: 'coverage-incomplete',
      message: 'Search Console history is not available for the selected dates. Choose dates that have finished syncing.',
      status: error.status,
      retry: false,
    }
  }

  // Registered-host scope mismatch arrives as HTTP 403/409 from the same-origin
  // proxy. Classify it before `toPartnerError`, which turns a generic 403 into
  // an expired Google token message.
  const record = recordOf(error)
  const data = recordOf(record?.data)
  const payload = recordOf(data?.data)
  const envelope = recordOf(data?.error) ?? recordOf(record?.error)
  const details = recordOf(record?.details) ?? recordOf(data?.details) ?? recordOf(payload?.details) ?? recordOf(envelope?.details)
  const refusalCodes = [
    stringField(record, 'statusMessage'),
    stringField(data, 'code'),
    stringField(data, 'statusMessage'),
    stringField(payload, 'code'),
    stringField(details, 'reason'),
  ]
  if (refusalCodes.includes('gsc_site_host_mismatch')) {
    const status = typeof record?.statusCode === 'number'
      ? record.statusCode
      : typeof record?.status === 'number'
        ? record.status
        : 403
    const expectedHost = stringField(details, 'expectedHost') ?? stringField(data, 'expectedHost') ?? stringField(payload, 'expectedHost')
    const registeredHost = stringField(details, 'registeredHost') ?? stringField(data, 'registeredHost') ?? stringField(payload, 'registeredHost')
    return {
      code: 'HOST_MISMATCH',
      message: expectedHost && registeredHost
        ? `Search Console tracks ${registeredHost}, while this Site uses ${expectedHost}.`
        : 'Search Console is linked to another host.',
      status,
      retry: false,
      ...(expectedHost ? { expectedHost } : {}),
      ...(registeredHost ? { registeredHost } : {}),
    }
  }

  // An entitlement refusal first. gscdump answers a full Free allowance or a
  // held Site with 409, which the generic mapping reads as "still being
  // prepared", and its message points to Local mode. Render the tag instead.
  const refusal = refusalFromError(error)
  if (refusal) {
    return {
      code: 'REFUSED',
      refusal,
      message: refusalMessage(refusal),
      status: refusal.reason === 'inspection_allowance' ? 429 : 409,
      retry: false,
    }
  }

  const partnerError = toPartnerError(error)
  const base = {
    message: messageFor(partnerError.kind, partnerError.message),
    status: partnerError.statusCode,
  }

  switch (partnerError.kind) {
    case 'auth':
      return { ...base, code: 'AUTH', retry: false }
    case 'permission':
      return { ...base, code: 'PERMISSION', retry: false }
    case 'not-found':
      return { ...base, code: 'NOT_FOUND', retry: false }
    case 'provisioning':
      return { ...base, code: 'PROVISIONING', retry: false }
    case 'rate-limit':
      return { ...base, code: 'RATE_LIMIT', retry: true }
    case 'server':
      return { ...base, code: 'SERVER', retry: true }
    case 'network':
      return { ...base, code: 'NETWORK', retry: true }
    case 'validation':
      return { ...base, code: 'VALIDATION', retry: false }
    case 'unknown':
      return { ...base, code: 'UNKNOWN', retry: true }
  }
}
