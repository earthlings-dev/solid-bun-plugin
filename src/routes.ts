/** Both builds replace this import with the same discovered route tree. */
import type { RouteDefinition } from '@solidjs/router'

/** File-based route definitions for createRouter. Set pages in buildApplication. */
export const pages: readonly RouteDefinition[] = missingPages()
function missingPages(): never {
  throw new Error('Build this entry with the pages directory in buildApplication().')
}
