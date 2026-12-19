/** Experimental TSRX has a second output. Sending only the module would lose scoped styles. */
import type { BunPlugin } from 'bun'

import { load } from './compile'
import { SolidError } from './diagnostics'
import { mapsEnabled } from './maps'
import { checkTarget, configure, type SolidOptions } from './options'
import { styles } from './styles'

const filter = /\.tsrx$/

/** Compile selected TSRX files and link their styles. Serve the emitted CSS alongside the client entry. */
export function tsrx(options: SolidOptions): BunPlugin {
  const settings = configure(options)
  if (settings.refresh) throw new SolidError('setup', 'Refresh requires the JSX plugin.')
  return {
    name: 'solid-tsrx',
    setup(build) {
      checkTarget(settings, build.config.target)
      const link = styles(build, 'solid-tsrx')
      const maps = mapsEnabled(build.config)
      build.onLoad({ namespace: 'file', filter }, (request) =>
        load(request, settings, { maps, html: !build.config.entrypoints, styles: { filter, link } }),
      )
    },
  }
}
