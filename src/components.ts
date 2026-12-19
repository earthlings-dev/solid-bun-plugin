/** Only paired builds supply directive registration. All hosts share the same file and target checks. */
import type { BunPlugin } from 'bun'

import { type Directives, load } from './compile'
import { SolidError } from './diagnostics'
import { mapsEnabled } from './maps'
import { checkTarget, configure, type SolidOptions } from './options'
import { registerParser } from './parser'
import { scripts } from './selection'

/** Create a new compiler hook with an optional manifest owned by this build pair. */
export function components(options: SolidOptions, directives?: Directives, addon?: string): BunPlugin {
  const settings = configure(options)
  if (addon !== undefined && (typeof addon !== 'string' || !addon.trim()))
    throw new SolidError('setup', 'Expected a nonempty native addon path.')
  if (addon && !directives && (settings.packages.length || settings.refresh))
    throw new SolidError('setup', 'Native compilation requires local roots and refresh disabled.')
  return {
    name: addon ? 'solid-native' : 'solid',
    setup(build) {
      checkTarget(settings, build.config.target)
      const html = !build.config.entrypoints
      if (settings.refresh && (!html || process.env['NODE_ENV'] === 'production'))
        throw new SolidError('setup', 'Enable refresh only in the HTML development host.')
      const maps = mapsEnabled(build.config)
      if (addon && (html || maps) && !directives)
        throw new SolidError('setup', 'Use solid() for HTML development or composed maps.')
      const useParser = !!addon && !maps && !html
      const native = useParser ? registerParser(build, settings, addon, directives) : undefined
      const filter = useParser && !directives ? /\.[jt]s$/ : scripts
      const stages = { maps, html, ...(native && { native }), ...(directives && { directives }) }
      build.onLoad({ namespace: 'file', filter }, (request) => load(request, settings, stages))
    },
  }
}
