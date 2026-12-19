/** Each server loads the already built application. The HTTP comparison never changes the SSR files. */
import { createServer, type RequestListener } from 'node:http'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import type { ApplicationHandler, serveApplication } from '@earthlings/solid-bun-plugin/server'

const adapter = process.argv[2]
const host = '127.0.0.1'
async function entry(path: string): Promise<unknown> {
  return import(pathToFileURL(resolve(path)).href)
}

function bunEntry(module: unknown): module is {
  default: ApplicationHandler
  serveApplication: typeof serveApplication
} {
  return (
    !!module &&
    typeof module === 'object' &&
    'default' in module &&
    'serveApplication' in module &&
    typeof module.serveApplication === 'function'
  )
}
function nodeEntry(
  module: unknown,
): module is { createListener(options: { static: boolean }): RequestListener } {
  return (
    !!module &&
    typeof module === 'object' &&
    'createListener' in module &&
    typeof module.createListener === 'function'
  )
}
function fetchEntry(module: unknown): module is { handleRequest(req: Request): Promise<Response> } {
  return (
    !!module &&
    typeof module === 'object' &&
    'handleRequest' in module &&
    typeof module.handleRequest === 'function'
  )
}

if (adapter === 'bun') {
  const module = await entry('bun-app/server.mjs')
  if (!bunEntry(module)) throw new Error('Missing the Bun application.')
  console.log(module.serveApplication(module.default, { port: 0 }).url.href)
} else if (adapter === 'fetch') {
  const module = await entry('dist/server/server.js')
  if (!fetchEntry(module)) throw new Error('Missing the Vite Fetch handler.')
  const server = Bun.serve({
    development: false,
    hostname: host,
    port: 0,
    fetch: (request) => module.handleRequest(request),
  })
  console.log(server.url.href)
} else if (adapter === 'http' || adapter === 'vite') {
  const module = await entry('dist/server/node.js')
  if (!nodeEntry(module)) throw new Error('Missing the Node HTTP listener.')
  const server = createServer(module.createListener({ static: adapter === 'vite' }))
  server.listen(0, host, () => {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected a TCP port.')
    console.log(`http://${host}:${address.port}/`)
  })
} else throw new TypeError('Unknown HTTP adapter.')
