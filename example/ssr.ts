/** Build both sides from one checkout and serve them only after both builds succeed. */
import { solid } from '@earthlings/solid-bun-plugin'

import { loadHandler } from './handler'

const router = Bun.argv.includes('--router')

async function bundle(generate: 'dom' | 'ssr') {
  const client = generate === 'dom'
  const entries = router ? { dom: 'router', ssr: 'routes' } : { dom: 'hydrate', ssr: 'server' }
  const entry = entries[generate]
  const result = await Bun.build({
    entrypoints: [`./src/${entry}.tsx`],
    target: client ? 'browser' : 'bun',
    minify: true,
    conditions: [client ? 'browser' : 'node', ...(router ? ['solid'] : [])],
    outdir: client ? './dist/client' : './dist/server',
    naming: '[name].[ext]',
    plugins: [solid({ generate, hydratable: true, packages: router ? ['@solidjs/router'] : [] })],
    throw: false,
  })
  const output = result.outputs.find((file) => file.kind === 'entry-point')
  if (!result.success || !output) throw new AggregateError(result.logs, `${entry} build failed.`)
  return output
}

const [html, client] = await Promise.all([bundle('ssr'), bundle('dom')])
const seatPage = await loadHandler(html.path, 'seatPage')
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: Number(process.env['PORT'] ?? 3000),
  routes: {
    '/': seatPage,
    '/seats': (request) => (router ? seatPage(request) : new Response(null, { status: 404 })),
    '/hydrate.js': () => new Response(client),
  },
})
console.log(server.url.href)
