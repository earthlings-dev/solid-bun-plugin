/** Bake loads one plugin for both graphs. Choose the renderer when each module reaches the hook. */
import type { BunPlugin } from 'bun'

import { load } from './compile'
import { configure, type SolidOptions } from './options'
import { scripts } from './selection'

/** Configure component pages under root. Include other component directories in sourceRoots. */
export function solidBake({
  root = 'app/pages',
  ...selection
}: { root?: string } & Pick<SolidOptions, 'sourceRoots' | 'packages'> = {}) {
  const base = { sourceRoots: [root], ...selection, dev: true, hydratable: true }
  const client = configure({ ...base, generate: 'dom' })
  const server = configure({ ...base, generate: 'ssr' })
  const plugin: BunPlugin = {
    name: 'solid-bake',
    setup(build) {
      build.onLoad({ filter: scripts, namespace: 'file' }, (request) => {
        const { side } = request as typeof request & { side?: string }
        if (side !== 'client' && side !== 'server')
          throw new Error('Expected Bun Bake to identify the compilation side.')
        return load(request, side === 'client' ? client : server, { html: true })
      })
    },
  }
  return {
    ...plugin,
    framework: {
      fileSystemRouterTypes: [
        {
          root,
          style: 'nextjs-pages',
          extensions: ['.tsx', '.jsx'],
          layouts: true,
          ignoreUnderscores: true,
          clientPages: true,
          serverEntryPoint: '@earthlings/solid-bun-plugin/bake/server',
          clientEntryPoint: '@earthlings/solid-bun-plugin/bake/client',
        },
      ],
    },
  }
}
