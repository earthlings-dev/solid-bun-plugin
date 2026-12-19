/** Check the same server module contract for fresh processes and graph replacements. */
import type { ApplicationHandler } from './server'

/** Check the runtime exports of a bundled entry before giving it to the HTTP host. */
function applicationEntry(input: unknown): input is { default: ApplicationHandler } {
  if (!input || typeof input !== 'object' || !('default' in input)) return false
  const app = input.default
  return (
    !!app &&
    typeof app === 'object' &&
    'fetch' in app &&
    typeof app.fetch === 'function' &&
    'routes' in app &&
    !!app.routes &&
    typeof app.routes === 'object' &&
    Object.values(app.routes).every(
      (route: unknown) => route instanceof Response || typeof route === 'function',
    )
  )
}

/** Reject incomplete exports before the listener admits traffic. */
export function applicationHandler(input: unknown): ApplicationHandler {
  if (!applicationEntry(input))
    throw new TypeError('The application entry must export routes and a request handler.')
  return input.default
}
