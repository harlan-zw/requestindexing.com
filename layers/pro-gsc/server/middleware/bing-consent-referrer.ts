import { defineEventHandler, getQuery, setResponseHeader } from 'h3'

/**
 * A partner Bing consent returns to the dashboard with a one-time handoff in
 * the URL (gscdump ADR-0049). Until the browser drops it, no request from this
 * page may send that URL on as a Referer.
 */
export default defineEventHandler((event) => {
  if (!event.path.startsWith('/pro/dashboard/'))
    return
  if (getQuery(event).handoff !== undefined)
    setResponseHeader(event, 'referrer-policy', 'no-referrer')
})
