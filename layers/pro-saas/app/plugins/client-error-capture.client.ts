import { defineNuxtPlugin } from 'nuxt/app'
import { pushClientError } from '../utils/client-error-buffer'

// Records recent client-side errors into a ring buffer so bug reports can
// attach diagnostic context. Patches console.error and listens for uncaught
// errors and unhandled promise rejections while keeping original console output.
export default defineNuxtPlugin(() => {
  const originalError = console.error.bind(console)
  console.error = (...args: unknown[]) => {
    pushClientError('console', args.map(stringifyArg).join(' '))
    originalError(...args)
  }

  window.addEventListener('error', (e) => {
    const where = e.filename ? ` (${e.filename}:${e.lineno}:${e.colno})` : ''
    pushClientError('error', `${e.message}${where}`)
  })

  window.addEventListener('unhandledrejection', (e) => {
    pushClientError('promise', stringifyArg(e.reason))
  })
})

function stringifyArg(arg: unknown): string {
  if (arg instanceof Error)
    return arg.stack || `${arg.name}: ${arg.message}`
  if (typeof arg === 'string')
    return arg
  try {
    return JSON.stringify(arg)
  }
  catch {
    return String(arg)
  }
}
