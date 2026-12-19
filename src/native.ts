/** Opt into Solid's Rust compiler in Bun's parser threads. Build the addon before using this entry. */
import type { BunPlugin } from 'bun'

import { components } from './components'
import { SolidError } from './diagnostics'
import { mapsEnabled } from './maps'
import { configure, type SolidOptions } from './options'
import { jsx } from './selection'

interface Binding {
  configure(
    roots: readonly string[],
    cwd: string,
    server: boolean,
    hydratable: boolean,
    dev: boolean,
  ): unknown
}

/** Compile regular source-root JSX and TSX on Linux x64. Supply the compiled .node path explicitly. */
export function solidNative(options: SolidOptions, addon: string): BunPlugin {
  const settings = configure(options)
  if (settings.packages.length || settings.refresh)
    throw new SolidError('setup', 'Native compilation requires local roots and refresh disabled.')
  const scripts = components(options, undefined, /\.[jt]s$/)
  return {
    name: 'solid-native',
    setup(build) {
      if (!build.config.entrypoints || mapsEnabled(build.config))
        throw new SolidError('setup', 'Use solid() for HTML development or composed maps.')
      const setup = scripts.setup(build)
      const napiModule = require(Bun.resolveSync(addon, settings.cwd)) as Binding
      const external = napiModule.configure(
        settings.sourceRoots,
        settings.cwd,
        settings.generate === 'ssr',
        settings.hydratable,
        settings.dev,
      )
      build.onBeforeParse(
        { filter: jsx, namespace: 'file' },
        { napiModule, external, symbol: 'solid_compile' },
      )
      return setup
    },
  }
}
