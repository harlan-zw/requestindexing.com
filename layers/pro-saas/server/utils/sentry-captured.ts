/**
 * Mark a failure the `logWarn`/`logError` Sentry sink already reported.
 *
 * `@harlan-zw/nuxt-sentry` on Cloudflare calls `@sentry/cloudflare`'s
 * `captureException(error)` directly, which skips only when `error` itself
 * carries `__sentry_captured__`. `@sentry/nuxt`'s Node Nitro hook inspects
 * `error.cause` instead. Marking both guarantees one report on every runtime.
 */
export function markCapturedBySentry(error: unknown): unknown {
  const target = typeof error === 'object' && error !== null ? error : new Error(String(error))
  try {
    Object.defineProperty(target, '__sentry_captured__', {
      value: true,
      enumerable: false,
      configurable: true,
      writable: true,
    })
  }
  catch {
    // A frozen or sealed error cannot carry the mark; a second capture is safer than losing it.
  }
  return target
}

/**
 * Attach an already-reported failure to a rethrown 5xx response error and mark
 * both objects so neither Cloudflare nor Node Nitro hooks capture it again.
 */
export function attachCapturedCause<E extends object>(responseError: E, cause: unknown): E {
  const markedCause = markCapturedBySentry(cause)
  Object.assign(responseError, { cause: markedCause })
  markCapturedBySentry(responseError)
  return responseError
}

/**
 * Suppress Sentry capture on a thrown 5xx response error and its cause across
 * both Cloudflare (`__sentry_captured__` on the error) and Node Nitro
 * (`__sentry_captured__` on `error.cause`).
 *
 * Use for expected retryable 5xx responses (such as gscdump `catalog-pending`
 * during Site onboarding) that warn locally without filing a Sentry issue.
 */
export function suppressSentryCapture<E extends object>(responseError: E, cause: unknown): E {
  return attachCapturedCause(responseError, cause)
}
