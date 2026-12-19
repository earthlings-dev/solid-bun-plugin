/** Run each Bun build in the same project directory as its Vite counterpart. */
import { basename } from 'node:path'

import { solid } from '@earthlings/solid-bun-plugin'
import { buildApplication } from '@earthlings/solid-bun-plugin/application'
import { buildBrowserScript } from '@earthlings/solid-bun-plugin/browser'

import { options } from '../../example/options'
import { browserProduction } from '../../src/production'

const mode = Bun.argv[2]
if (mode === 'office') {
  const result = await buildApplication(options)
  await Bun.write('bun-app/server.mjs', result.entry)
  await Bun.write('bun-app/functions.json', JSON.stringify(result.manifest))
  for (const file of result.client.outputs) await Bun.write('bun-app/client/' + basename(file.path), file)
} else if (mode === 'graph' || mode === 'trace') {
  const control = Bun.argv[3]
  if (control === undefined) {
    const result = await buildBrowserScript({ entrypoint: './src/mount.tsx', sourcemap: mode === 'trace' })
    await Bun.write('bun-client/client.js', result.code)
    if (result.map) await Bun.write('bun-client/client.js.map', result.map)
  } else if (control === 'standard' || control === 'unshaken') {
    const result = await Bun.build({
      ...browserProduction,
      ...(control === 'standard' && { minify: true }),
      ...(control === 'unshaken' && { treeShaking: false }),
      entrypoints: ['./src/mount.tsx'],
      target: 'browser',
      outdir: 'bun-client',
      naming: 'client.[ext]',
      sourcemap: mode === 'trace' ? 'external' : 'none',
      inputSourcemaps: mode === 'trace',
      plugins: [solid({ generate: 'dom' })],
    })
    if (!result.success) throw new AggregateError(result.logs, 'Bun failed to build the component graph.')
  } else throw new TypeError('Unknown Bun comparison control.')
} else throw new TypeError('Unknown Bun target.')
