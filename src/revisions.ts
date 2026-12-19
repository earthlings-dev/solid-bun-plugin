/**
 * Retire one bundled application only after its last response finishes.
 * Solid uses symbol properties of globalThis for registrations. Give bundled code its own
 * globalThis binding so a failed candidate cannot change an active function's implementation.
 */
import type { ApplicationBuild } from './application'
import { applicationHandler } from './entry'
import type { ApplicationHandler } from './server'

function registryScope() {
  const local: Record<PropertyKey, unknown> = {}
  Object.setPrototypeOf(local, null)
  const scope = new Proxy(local, {
    get(target, key) {
      if (typeof key === 'symbol' || Object.hasOwn(target, key)) return target[key]
      return Reflect.get(globalThis, key) as unknown
    },
    has(target, key) {
      return Object.hasOwn(target, key) || (typeof key === 'string' && key in globalThis)
    },
  })
  local['globalThis'] = scope
  return scope
}

/** A completed installation does not imply that the previous generation has finished streaming. */
export interface Replacement {
  /** Sequence number of the newly active graph. */
  revision: number
  /** Resolves after the previous graph has released its native resources. */
  drained: Promise<void>
}

class Revision {
  private active = 0
  private retiring = false
  private readonly closed = Promise.withResolvers<void>()
  private readonly live = new Set<AbortController>()

  constructor(
    private readonly graph: Bun.ModuleGraph,
    private readonly app: ApplicationHandler,
  ) {}
  static async load(build: ApplicationBuild) {
    const scope = registryScope()
    const graph = new Bun.ModuleGraph({ globals: { globalThis: scope } })
    const url = URL.createObjectURL(build.entry)
    try {
      const loaded = applicationHandler(await graph.import(url))
      if (build.manifest.length && !Object.hasOwn(scope, Symbol.for('solid.ServerFunctionRegistrations')))
        throw new Error('Solid did not initialize a revision-local registry.')
      return new Revision(graph, loaded)
    } catch (error) {
      graph.dispose()
      throw error
    } finally {
      URL.revokeObjectURL(url)
    }
  }

  private finish() {
    if (this.retiring && !this.active) {
      this.graph.dispose()
      this.closed.resolve()
    }
  }
  retire() {
    if (this.retiring) return this.closed.promise
    this.retiring = true
    for (const controller of this.live) controller.abort()
    this.finish()
    return this.closed.promise
  }

  async fetch(request: Request) {
    this.active++
    const graph = this.graph
    const live = new URL(request.url).pathname.startsWith('/_server/live/')
    const controller = new AbortController()
    if (live) this.live.add(controller)
    let released = false
    const release = () => {
      if (released) return
      released = true
      this.live.delete(controller)
      this.active--
      this.finish()
    }
    try {
      const input = live
        ? new Request(request, { signal: AbortSignal.any([request.signal, controller.signal]) })
        : request
      const response = await graph.run(() => this.app.fetch(input))
      const init = {
        headers: new Headers(response.headers),
        status: response.status,
        statusText: response.statusText,
      }
      const stream = response.body
      if (!stream) {
        release()
        return new Response(null, init)
      }
      const reader = graph.run(() => stream.getReader())
      // A returned Response can still own work. Drain one chunk per pull in the original context.
      let cancelling = false
      const body = new ReadableStream<Uint8Array>({
        async pull(sink) {
          try {
            const part = await graph.run(() => reader.read())
            if (cancelling) return
            if (part.done) {
              sink.close()
              release()
            } else sink.enqueue(part.value)
          } catch (error) {
            if (cancelling) return
            sink.error(error)
            release()
          }
        },
        async cancel(reason) {
          // Cancelling resolves a pending read before the source's cleanup promise settles.
          cancelling = true
          try {
            await graph.run(() => reader.cancel(reason))
          } finally {
            release()
          }
        },
      })
      return new Response(body, init)
    } catch (error) {
      release()
      throw error
    }
  }
}

/** Replace trusted application code without exposing a candidate before its startup checks finish. */
export class ApplicationHost implements AsyncDisposable {
  private current: Revision | undefined
  private revision = 0
  private candidate: Promise<Revision> | undefined
  private readonly drains = new Set<Promise<void>>()
  private closing: Promise<void> | undefined

  /** Pass this handler to Bun.serve. New requests see either the old or the fully initialized application. */
  readonly fetch = (request: Request) =>
    this.current?.fetch(request) ?? Promise.resolve(new Response(null, { status: 503 }))

  /** Reject overlapping replacements. A rejected candidate leaves the previous application active. */
  async replace(build: ApplicationBuild): Promise<Replacement> {
    if (this.closing || this.candidate) throw new Error('The application host is busy or closing.')
    this.candidate = Revision.load(build)
    try {
      const next = await this.candidate
      if (this.closing) {
        await next.retire()
        throw new Error('The application host closed during startup.')
      }
      const previous = this.current
      this.current = next
      const drained = previous?.retire() ?? Promise.resolve()
      this.drains.add(drained)
      const released = () => this.drains.delete(drained)
      drained.then(released, released)
      return { revision: ++this.revision, drained }
    } finally {
      this.candidate = undefined
    }
  }

  /** Stop admission and await startup, response completion, and disposal. */
  close() {
    if (!this.closing) {
      const last = this.current
      this.current = undefined
      const candidate = this.candidate
      this.closing = Promise.resolve().then(async () => {
        const finishing = last?.retire()
        if (candidate) {
          const [result] = await Promise.allSettled([candidate])
          if (result.status === 'fulfilled') await result.value.retire()
        }
        await Promise.all([finishing, ...this.drains])
      })
    }
    return this.closing
  }
  [Symbol.asyncDispose]() {
    return this.close()
  }
}
