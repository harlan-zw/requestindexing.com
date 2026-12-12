import { defineNuxtPlugin } from 'nuxt/app'
import { formatClientErrorValue, pushClientError, stripDiagnosticUrl } from '../utils/client-error-buffer'

function selectPrimaryErrorArg(args: unknown[]): unknown {
  return args.find((arg) => {
    try {
      return arg instanceof Error
    }
    catch {
      return false
    }
  }) ?? args[0]
}

// Records recent client errors into a ring buffer for bug report diagnostics.
// Patches console.error and listens for uncaught errors and unhandled promise rejections
// while keeping original console output isolated from capture failures.
export default defineNuxtPlugin(() => {
  const originalConsoleError = console.error.bind(console)
  console.error = (...args: unknown[]) => {
    try {
      const primary = selectPrimaryErrorArg(args)
      if (primary !== undefined)
        pushClientError('console', primary)
    }
    catch {
      // Diagnostic capture must never disrupt console.error.
    }
    originalConsoleError(...args)
  }

  window.addEventListener('error', (e) => {
    try {
      const filename = e.filename ? stripDiagnosticUrl(e.filename) : ''
      const where = filename ? ` (${filename}:${e.lineno}:${e.colno})` : ''
      const message = (e.error != null ? formatClientErrorValue(e.error) : '') || formatClientErrorValue(e.message)
      if (message || where)
        pushClientError('error', `${message}${where}`.trim())
    }
    catch {
      // Diagnostic capture must never throw inside global listeners.
    }
  })

  window.addEventListener('unhandledrejection', (e) => {
    try {
      pushClientError('promise', e.reason)
    }
    catch {
      // Diagnostic capture must never throw inside global listeners.
    }
  })
})
