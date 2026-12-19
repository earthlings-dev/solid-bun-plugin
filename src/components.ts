/** Only paired builds supply directive registration. All hosts share the same file and target checks. */
import type { BunPlugin } from 'bun'

import { type Directives, load } from './compile'
import { SolidError } from './diagnostics'
import { mapsEnabled } from './maps'
import { checkTarget, configure, type SolidOptions } from './options'
import { scripts } from './selection'

/** Create a new compiler hook with an optional manifest owned by this build pair. */
export function components(options: SolidOptions, directives?: Directives, filter = scripts): BunPlugin {
  const settings = configure(options)
  return {
    name: 'solid',
    setup(build) {
      checkTarget(settings, build.config.target)
      const html = !build.config.entrypoints
      if (settings.refresh && (!html || process.env['NODE_ENV'] === 'production'))
        throw new SolidError('setup', 'Enable refresh only in the HTML development host.')
      const stages = { maps: mapsEnabled(build.config), html, ...(directives && { directives }) }
      build.onLoad({ namespace: 'file', filter }, (request) => load(request, settings, stages))
    },
  }
}
