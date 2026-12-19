/** Exercise the example's public server references and decode each first value and update. */
import { buildApplication, loadApplication } from '@earthlings/solid-bun-plugin/application'
import { serveApplication } from '@earthlings/solid-bun-plugin/server'
import { deserializeStream, EventStreamReader } from '@solidjs/web/server-functions/client'
import { decodeResponse } from '@solidjs/web/server-functions/server'

import { office, project, required } from '../project'
import { type Measurements, now, repeat } from './measure'

const updatesPerGroup = 2

export async function book(endpoint: URL, buildId?: string) {
  const form = new FormData()
  form.set('count', '1')
  const start = now()
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      origin: endpoint.origin,
      'X-Server-Function-Format': '2',
      ...(buildId && { 'X-Server-Function-Build': buildId }),
    },
    body: form,
    signal: AbortSignal.timeout(10000),
  })
  if (!response.ok) throw new Error(`Booking failed with HTTP ${response.status}.`)
  const count = await decodeResponse(response)
  await response.bytes()
  if (!Number.isSafeInteger(count) || typeof count !== 'number')
    throw new Error('Expected the remaining seat count.')
  return { count, elapsed: now() - start }
}

function iterable(value: unknown): value is AsyncIterable<unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    Symbol.asyncIterator in value &&
    typeof value[Symbol.asyncIterator] === 'function'
  )
}

export async function subscribe(endpoint: URL, signal: AbortSignal, initial: number) {
  const start = now()
  const response = await fetch(endpoint, {
    headers: { origin: endpoint.origin, 'X-Server-Function-Format': '8' },
    signal,
  })
  if (!response.ok || !response.headers.get('content-type')?.startsWith('text/event-stream'))
    throw new Error(`Expected a live response. Received HTTP ${response.status}.`)
  const wire = {
    open: (stream: ReadableStream<Uint8Array>): EventStreamReader => new EventStreamReader(stream, wire),
  }
  const source = await deserializeStream(response, undefined, wire)
  if (!iterable(source)) throw new Error('Expected a stream of inventory values.')
  const iterator = source[Symbol.asyncIterator]()
  async function receive(expected: number) {
    const next = await iterator.next()
    if (next.done || next.value !== expected)
      throw new Error(`Expected ${expected} remaining seats in the live query.`)
    return now()
  }
  const connected = (await receive(initial)) - start
  return { connected, receive }
}

async function mutations(metrics: Measurements, endpoint: URL, concurrency: number, count: number) {
  let remaining = count
  const prefix = `mutation.${concurrency}`
  await repeat(metrics.runs, async (index) => {
    const start = now()
    const replies = await Promise.all(Array.from({ length: concurrency }, () => book(endpoint)))
    const elapsed = now() - start
    const counts = replies.map((reply) => reply.count).sort((a, b) => b - a)
    for (const result of counts) {
      remaining--
      if (result !== remaining) throw new Error('A concurrent reservation was duplicated or lost.')
    }
    if (index) {
      metrics.record(prefix + '.latency', 'ms', ...replies.map((reply) => reply.elapsed))
      metrics.record(prefix + '.throughput', 'ops/s', (1000 * concurrency) / elapsed)
    }
  })
  return remaining
}

async function updates(
  metrics: Measurements,
  endpoints: { book: URL; live: URL },
  clients: number,
  count: number,
  server: Pick<Bun.Server<unknown>, 'pendingRequests'>,
) {
  const prefix = `live.${clients}`
  let remaining = count
  await repeat(metrics.runs, async (index) => {
    const close = new AbortController()
    const signal = AbortSignal.any([close.signal, AbortSignal.timeout(10000)])
    try {
      const initial = remaining
      const readers = await Promise.all(
        Array.from({ length: clients }, () => subscribe(endpoints.live, signal, initial)),
      )
      if (index) metrics.record(prefix + '.subscribe', 'ms', ...readers.map((reader) => reader.connected))
      // Reuse every connection for a second update. Coalescing cannot hide a missed delivery.
      for (let step = 0; step < updatesPerGroup; step++) {
        remaining--
        const expected = remaining
        const start = now()
        const [reservation, arrivals] = await Promise.all([
          book(endpoints.book),
          Promise.all(readers.map((reader) => reader.receive(expected))),
        ])
        if (reservation.count !== expected)
          throw new Error('The reservation disagrees with the live inventory.')
        if (index) {
          metrics.record(prefix + '.propagation', 'ms', ...arrivals.map((time) => time - start))
          metrics.record(prefix + '.lastSubscriber', 'ms', Math.max(...arrivals) - start)
        }
      }
    } finally {
      close.abort()
    }
    const end = now() + 3000
    while (server.pendingRequests && now() < end) await Bun.sleep(2)
    if (server.pendingRequests) throw new Error('Live connections remained open after cancellation.')
  })
  return remaining
}

export async function live(metrics: Measurements) {
  metrics.progress('Building the reservation application for concurrent clients')
  await using app = await project()
  await app.copyExample()
  const levels = [1, 8, 32]
  let count = levels.reduce((total, n) => total + n + updatesPerGroup, 0) * (metrics.runs + 1)
  await app.write('src/seats.ts', `export const capacity=${count}`)
  const build = await buildApplication(office(app))
  using server = serveApplication(await loadApplication(build), { port: 0 })
  function endpoint(name: string, kind: string) {
    const entry = required(
      build.manifest.find((fn) => fn.name === name),
      name,
    )
    return new URL(`_server/${kind}/${encodeURIComponent(entry.id)}`, server.url)
  }
  const endpoints = { book: endpoint('book', 'data'), live: endpoint('watchSeats', 'live') }
  for (const n of levels) {
    metrics.progress(`Measuring bursts of ${n} bookings and delivery to ${n} live clients`)
    count = await mutations(metrics, endpoints.book, n, count)
    count = await updates(metrics, endpoints, n, count, server)
    const state = await fetch(new URL('api/count', server.url), { signal: AbortSignal.timeout(3000) })
    if ((await state.json()) !== count)
      throw new Error('The HTTP inventory differs from the last reservation.')
  }
}
