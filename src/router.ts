/** Share the exact same route tree for SSR matching and mutation preloads. Import on the server only. */
import type { RouteDefinition, RouterInstance } from '@solidjs/router'
import { createFlightDataCollector } from '@solidjs/router/server'

/** Spread these options into a ServerApplication and supply its render and authorize callbacks. */
export function routerIntegration(router: RouterInstance<readonly RouteDefinition[]>) {
  return {
    match: (url: string) => router.match(url).length > 0,
    functions: { collectFlightData: createFlightDataCollector(router) },
  }
}
