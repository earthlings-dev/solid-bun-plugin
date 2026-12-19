/** Bun owns resolution, linking, and delivery. Each plugin instance picks one Solid renderer. */
import type { BunPlugin } from 'bun'

import { load } from './compile'
import { checkTarget, configure, type SolidOptions } from './options'
import { jsx } from './selection'

export type { SolidOptions } from './options'
export { SolidError } from './diagnostics'

/**
 * Compile selected JSX and TSX in a Bun bundle. Skipped requests pass to the next loader.
 * @throws SolidError for invalid options or an incompatible build target during setup.
 * @example
 * await Bun.build({ entrypoints: ['./src/client.tsx'], plugins: [solid({ generate: 'dom' })] })
 */
export function solid(options: SolidOptions): BunPlugin {
  const settings = configure(options)
  return {
    name: 'solid',
    setup(build) {
      checkTarget(settings, build.config.target)
      build.onLoad({ namespace: 'file', filter: jsx }, (request) => load(request, settings))
    },
  }
}
