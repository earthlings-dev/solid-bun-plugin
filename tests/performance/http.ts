/** Exercise both complete deployments, then hold the production handler fixed across HTTP adapters. */
import { decodeResponse } from '@solidjs/web/server-functions/server'

import { project, required } from '../project'
import { book, subscribe } from './live'
import { type Measurements, now, repeat } from './measure'
import { type Builder, builders, buildTarget, prepareOffice, type Project, startHost } from './targets'
import type { Toolchain } from './toolchain'

function functionIds(functions: unknown) {
  if (!Array.isArray(functions)) throw new Error('Missing server function manifest.')
  const ids = new Map<string, string>()
  for (const fn of functions as unknown[]) {
    if (
      !fn ||
      typeof fn !== 'object' ||
      !('id' in fn) ||
      typeof fn.id !== 'string' ||
      !('name' in fn) ||
      typeof fn.name !== 'string' ||
      ids.has(fn.name)
    )
      throw new TypeError('Invalid or duplicate server function.')
    ids.set(fn.name, fn.id)
  }
  return ids
}

export async function references(app: Project, builder: Builder, url: string) {
  const path = builder === 'vite' ? 'dist/server/.vite/solid-server-functions.json' : 'bun-app/functions.json'
  const input: unknown = await Bun.file(app.path(path)).json()
  const manifest = input && typeof input === 'object' && 'functions' in input ? input : undefined
  const ids = functionIds(manifest?.functions ?? input)
  const buildId =
    manifest && 'buildId' in manifest && typeof manifest.buildId === 'string' ? manifest.buildId : undefined
  if (builder === 'vite' && !buildId) throw new Error('Missing Vite build identity.')
  function endpoint(name: string, wire = 'data') {
    return new URL(`_server/${wire}/${encodeURIComponent(required(ids.get(name), name))}`, url)
  }
  return {
    read: endpoint('readSeats'),
    book: endpoint('book'),
    live: endpoint('watchSeats', 'live'),
    buildId,
  }
}

export async function readInventory(endpoint: URL, expected: number) {
  const response = await fetch(endpoint, {
    headers: { origin: endpoint.origin, 'X-Server-Function-Format': '8' },
    signal: AbortSignal.timeout(10000),
  })
  if (!response.ok || (await decodeResponse(response)) !== expected)
    throw new Error('The server query returned the wrong inventory.')
  await response.bytes()
}

async function page(url: string, path: string) {
  const start = now()
  const response = await fetch(url + path, { signal: AbortSignal.timeout(10000) })
  if (!response.ok) throw new Error(`Page returned ${response.status}.`)
  const stream = required(response.body, 'SSR stream')
  let first: number | undefined
  const parts: Uint8Array[] = []
  for await (const part of stream) {
    first ??= now() - start
    parts.push(part)
  }
  const complete = now() - start
  const html = Buffer.concat(parts).toString()
  if (
    !html.includes(path ? 'Reservations' : 'Box office') ||
    !html.includes('type="module"') ||
    (path && (!html.includes('id="query"') || !html.includes('id="live"')))
  )
    throw new Error('The host returned an incomplete document for /' + path)
  return { first: required(first, 'first response byte'), complete }
}

async function pages(metrics: Measurements, prefix: string, url: string) {
  for (const path of ['', 'seats']) {
    for (const concurrency of [1, 16]) {
      const key = `${prefix}.${path || 'home'}.${concurrency}`
      metrics.progress(`Requesting /${path} on ${prefix} with ${concurrency} concurrent requests`)
      await repeat(metrics.runs, async (index) => {
        const start = now()
        const results = await Promise.all(Array.from({ length: concurrency }, () => page(url, path)))
        if (!index) return
        metrics.record(key + '.throughput', 'ops/s', (1000 * concurrency) / (now() - start))
        metrics.record(key + '.firstByte', 'ms', ...results.map((x) => x.first))
        metrics.record(key + '.complete', 'ms', ...results.map((x) => x.complete))
      })
    }
  }
}

async function inventory(metrics: Measurements, app: Project, builder: Builder, url: string) {
  const endpoints = await references(app, builder, url)
  metrics.progress(`Verifying query reads, reservations, and live delivery on ${builder}`)
  await repeat(metrics.runs, async (index) => {
    const remaining = metrics.runs + 2 - index
    const start = now()
    await readInventory(endpoints.read, remaining)
    const query = now() - start
    const stop = new AbortController()
    try {
      const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(10000)])
      const listeners = await Promise.all([
        subscribe(endpoints.live, signal, remaining),
        subscribe(endpoints.live, signal, remaining),
      ])
      const before = now()
      const [reply, arrivals] = await Promise.all([
        book(endpoints.book, endpoints.buildId),
        Promise.all(listeners.map((reader) => reader.receive(remaining - 1))),
      ])
      if (reply.count !== remaining - 1) throw new Error('The mutation returned stale inventory.')
      if (!index) return
      metrics.record(builder + '.query', 'ms', query)
      metrics.record(builder + '.mutation', 'ms', reply.elapsed)
      metrics.record(builder + '.lastSubscriber', 'ms', Math.max(...arrivals) - before)
    } finally {
      stop.abort()
    }
  })
  await readInventory(endpoints.read, 1)
}

export async function http(metrics: Measurements, tools: Toolchain) {
  await using app = await project()
  await prepareOffice(app)
  await app.write('src/seats.ts', `export const capacity=${metrics.runs + 2}`)
  for (const builder of builders) {
    metrics.progress('Preparing the production host for ' + builder)
    await buildTarget(app, tools, builder, 'office')
    await using server = await startHost(app, tools, builder)
    await pages(metrics, builder, server.url)
    await inventory(metrics, app, builder, server.url)
  }
  for (const name of ['query', 'mutation', 'lastSubscriber']) metrics.pair('bun.' + name, 'vite.' + name)
  for (const adapter of ['fetch', 'bunHttp', 'nodeHttp'] as const) {
    await using server = await startHost(app, tools, adapter)
    await pages(metrics, adapter, server.url)
  }
  for (const [subject, reference] of [
    ['bun', 'vite'],
    ['fetch', 'nodeHttp'],
    ['bunHttp', 'nodeHttp'],
    ['fetch', 'bunHttp'],
  ] as const) {
    for (const path of ['home', 'seats']) {
      for (const n of [1, 16]) {
        for (const metric of ['throughput', 'firstByte', 'complete']) {
          const suffix = `.${path}.${n}.${metric}`
          metrics.pair(subject + suffix, reference + suffix)
        }
      }
    }
  }
}
