/** Serve the booking page and call the private handler only after admitting the request. */
import { buildServerFunctions } from '@earthlings/solid-bun-plugin/server-functions'
import type { handleServerFunctionRequest } from '@solidjs/web/server-functions/server'

const { client, server } = await buildServerFunctions({ client: './src/booking.tsx' })
const script = client.outputs.find((file) => file.kind === 'entry-point')
const handler = server.outputs.find((file) => file.kind === 'entry-point')
if (!script || !handler) throw new Error('Expected a client entry and a handler.')
const path = './dist/handler.js'
await Bun.write(path, handler)
const { default: dispatch } = (await import(path)) as {
  default: typeof handleServerFunctionRequest
}

// This local demo admits anyone who visits the page. Real applications must check the user's permissions.
const ticket = crypto.randomUUID()
const host = Bun.serve({
  hostname: '127.0.0.1',
  port: Number(process.env['PORT'] ?? 3000),
  routes: {
    '/': () =>
      new Response(Bun.file('./index.html'), {
        headers: { 'Set-Cookie': `ticket=${ticket}; HttpOnly; SameSite=Strict; Path=/` },
      }),
    '/client.js': () => new Response(script),
    '/_server/*': (request) =>
      request.cookies.get('ticket') === ticket ? dispatch(request) : new Response(null, { status: 403 }),
  },
})
console.log(host.url.href)
