/** This entry runs in Node from the copied application. Let Solid's own Vite plugin build both environments. */
import { resolve } from 'node:path'

import solid from '@solidjs/vite-plugin'
import { build, createBuilder, createServer, type InlineConfig, type Plugin } from 'vite'

const mode = process.argv[2]
const tooling = mode === 'tooling'
const application = mode === 'office'
const serve = mode === 'dev' || tooling
const config: InlineConfig = {
  configFile: false,
  cacheDir: '.vite',
  envFile: false,
  root: process.cwd(),
  logLevel: 'error',
  resolve: {
    alias: {
      '@earthlings/solid-bun-plugin/routes': resolve('routes.js'),
      '@earthlings/solid-bun-plugin/router': resolve(import.meta.dirname, '../../src/router.ts'),
      'office-document': resolve(import.meta.dirname, '../../src/document.ts'),
    },
  },
  ssr: { noExternal: ['@solidjs/router'] },
  plugins: [
    solid({
      compiler: 'native',
      ssr: application,
      diagnostics: tooling,
      performanceTracks: tooling,
      ...(application && {
        start: {
          entries: { client: 'src/full-client.tsx', server: 'server.ts' },
          nodeServer: true,
          devtools: false,
          middleware: 'middleware.ts',
        },
        serverFunctions: { serverSetup: 'register.ts' },
      }),
    }),
  ],
}

function observeLeaves(): Plugin {
  return {
    name: 'observe-picker',
    enforce: 'post',
    transform(_code, id) {
      const name = /\/(picker\d+\.tsx)(?:\?|$)/.exec(id)?.[1]
      if (name) console.error('compiled-leaf', name)
    },
  }
}

if (serve) {
  const server = await createServer({
    ...config,
    plugins: [...(config.plugins ?? []), observeLeaves()],
    server: { host: '127.0.0.1', port: 0, fs: { allow: [resolve(import.meta.dirname, '../..')] } },
  })
  await server.listen()
  const address = server.httpServer?.address()
  if (!address || typeof address === 'string') throw new Error('Vite did not bind a TCP port.')
  console.log(`http://127.0.0.1:${address.port}/`)
} else if (application) {
  const builder = await createBuilder(config)
  await builder.buildApp()
} else if (mode === 'graph' || mode === 'trace') {
  await build({
    ...config,
    build: {
      outDir: 'vite-client',
      sourcemap: mode === 'trace' ? 'hidden' : false,
      rolldownOptions: { input: 'src/mount.tsx', output: { entryFileNames: 'client.js' } },
    },
  })
} else throw new TypeError('Unknown Vite target.')
