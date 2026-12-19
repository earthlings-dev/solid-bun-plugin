/** Rebuild both graphs for source edits and changes to the set of pages. Keep serving the last good pair. */
import { type FSWatcher, watch } from 'node:fs'
import { relative, resolve } from 'node:path'

import { type ApplicationOptions, buildRevision } from './application'
import { ApplicationHost } from './revisions'

/** New connections receive the current revision even if they missed the activation event. */
function revisionEvents() {
  const clients = new Set<ReadableStreamDefaultController<Uint8Array>>()
  let current = ''
  function publish(client: ReadableStreamDefaultController<Uint8Array>) {
    client.enqueue(new TextEncoder().encode(`data: ${current}\n\n`))
  }
  return {
    get active() {
      return current.length > 0
    },
    activate(id: string) {
      current = id
      for (const client of clients) publish(client)
    },
    subscribe() {
      let client: ReadableStreamDefaultController<Uint8Array>
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            client = controller
            clients.add(client)
            publish(client)
          },
          cancel() {
            clients.delete(client)
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' } },
      )
    },
    close() {
      for (const client of clients) client.close()
      clients.clear()
    },
  }
}

/** Start a loopback development server. Dispose it to stop observing inputs and drain the current revision. */
export async function develop(options: ApplicationOptions, port = 3000) {
  const host = new ApplicationHost()
  const roots = [
    ...new Set(
      [...(options.sourceRoots ?? ['src']), ...(options.pages ? [options.pages] : [])].map((root) =>
        resolve(root),
      ),
    ),
  ]
  const watchers: FSWatcher[] = []
  const events = revisionEvents()
  let dirty = true
  let stopped = false
  let pending: Promise<void> | undefined
  async function rebuild() {
    while (dirty && !stopped) {
      dirty = false
      const id = Bun.randomUUIDv7()
      try {
        const build = await buildRevision(options, id)
        if (stopped || dirty) continue
        const { revision } = await host.replace(build)
        events.activate(id)
        console.error('Activated Solid revision', revision)
      } catch (error) {
        if (!events.active && !dirty) throw error
        console.error('Solid rebuild failed. The previous revision remains active.', error)
      }
    }
  }
  function refresh() {
    if (stopped) return
    dirty = true
    if (!pending) {
      pending = rebuild().finally(() => {
        pending = undefined
        if (dirty && !stopped) refresh()
      })
    }
  }
  async function stop() {
    stopped = true
    for (const watcher of watchers) watcher.close()
    events.close()
    try {
      await pending
    } finally {
      await host.close()
    }
  }
  try {
    for (const root of roots) {
      if (roots.some((other) => other !== root && !relative(other, root).startsWith('..'))) continue
      const watcher = watch(root, { recursive: true }, refresh)
      watchers.push(watcher)
      watcher.on('error', (error) => console.error('Solid input watcher failed', error))
    }
    refresh()
    await pending
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port,
      development: false,
      routes: {
        '/_solid/updates'(request, listener) {
          listener.timeout(request, 0)
          return events.subscribe()
        },
      },
      fetch(request, listener) {
        if (new URL(request.url).pathname.startsWith('/_server/live/')) listener.timeout(request, 0)
        return host.fetch(request)
      },
    })
    return {
      url: server.url,
      async [Symbol.asyncDispose]() {
        const closing = server.stop(true)
        try {
          await stop()
        } finally {
          await closing
        }
      },
    }
  } catch (error) {
    await stop()
    throw error
  }
}
