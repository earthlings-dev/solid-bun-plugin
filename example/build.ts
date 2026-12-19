/** Serve the finished bundle. The separate development host watches source files. */
import { solid } from '@earthlings/solid-bun-plugin'

const build = await Bun.build({
  entrypoints: ['./src/client.tsx'],
  target: 'browser',
  minify: true,
  outdir: './dist',
  naming: '[name].[ext]',
  plugins: [solid({ generate: 'dom' })],
  throw: false,
})

if (!build.success) throw new AggregateError(build.logs, 'Client build failed.')

const server = Bun.serve({
  hostname: '127.0.0.1',
  port: Number(process.env['PORT'] ?? 3000),
  routes: {
    '/': () => new Response(Bun.file('./index.html')),
    '/client.js': () => new Response(Bun.file('./dist/client.js')),
  },
})
console.log(server.url.href)
