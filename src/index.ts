/** Bun owns resolution, linking, and delivery. Each plugin instance picks one Solid renderer. */
import type { BunPlugin } from 'bun'

import { components } from './components'
import type { SolidOptions } from './options'

export type { SolidOptions } from './options'
export { SolidError } from './diagnostics'

/**
 * Compile selected JSX and TSX in a Bun bundle. Skipped requests pass to the next loader.
 * Selected JS and TS also receive a server directive check before delegation.
 * Enable inputSourcemaps and sourcemap on Bun.build to compose compiler maps.
 * @throws SolidError for invalid options or an incompatible build target during setup.
 * @example
 * await Bun.build({ entrypoints: ['./src/client.tsx'], plugins: [solid({ generate: 'dom' })] })
 */
export function solid(options: SolidOptions): BunPlugin {
  return components(options)
}
