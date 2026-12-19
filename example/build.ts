/** Serve the finished bundle. The separate development host watches source files. */
import { buildBrowserScript } from '@earthlings/solid-bun-plugin/browser'

const build = await buildBrowserScript({ entrypoint: './src/client.tsx' })
await Bun.write('./dist/client.js', build.code)

const server = Bun.serve({
  hostname: '127.0.0.1',
  port: Number(process.env['PORT'] ?? 3000),
  routes: {
    '/': () => new Response(Bun.file('./index.html')),
    '/client.js': () => new Response(Bun.file('./dist/client.js')),
  },
})
console.log(server.url.href)
