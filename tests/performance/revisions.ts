/** Measure replacement after warmup and keep ordered memory samples across drained revisions. */
import { heapSize } from 'bun:jsc'

import { type ApplicationBuild, buildApplication } from '@earthlings/solid-bun-plugin/application'
import { ApplicationHost } from '@earthlings/solid-bun-plugin/revisions'
import { decodeResponse } from '@solidjs/web/server-functions/server'

import { office, project, required } from '../project'
import { type Measurements, now } from './measure'

const origin = 'http://localhost'

async function switchGraph(
  host: ApplicationHost,
  build: ApplicationBuild,
  previous: number,
  expected: number,
) {
  const page = await host.fetch(new Request(origin + '/seats'))
  if (!page.ok) throw new Error('Failed to render the outgoing revision.')
  try {
    const start = now()
    const result = await host.replace(build)
    const install = now() - start
    const id = required(
      build.manifest.find((fn) => fn.name === 'readSeats'),
      'readSeats',
    ).id
    const request = new Request(origin + '/_server/data/' + encodeURIComponent(id), {
      headers: { origin, 'X-Server-Function-Format': '8' },
    })
    const current = await host.fetch(request)
    const count = await decodeResponse(current)
    await current.bytes()
    if (count !== expected || !current.ok) throw new Error('The new registration returned stale inventory.')
    if (Bun.peek.status(result.drained) !== 'pending')
      throw new Error('The previous graph retired during a response.')
    const drainStart = now()
    const html = await page.text()
    await result.drained
    const drain = now() - drainStart
    if (!html.includes(`<!--$-->${previous}<!--/--> left`))
      throw new Error('The outgoing stream used the new inventory.')
    return { install, drain, revision: result.revision }
  } finally {
    if (!page.bodyUsed) await page.body?.cancel()
  }
}

async function memory(metrics: Measurements, closed = false) {
  await Bun.sleep(0)
  Bun.gc(true)
  metrics.record(closed ? 'revisions.closedRSS' : 'revisions.rss', 'bytes', process.memoryUsage.rss())
  metrics.record(closed ? 'revisions.closedHeap' : 'revisions.heap', 'bytes', heapSize())
}

export async function revisions(metrics: Measurements) {
  metrics.progress('Building two application revisions with distinct inventory and identical wire IDs')
  await using app = await project()
  await app.copyExample()
  const options = office(app)
  const one = await buildApplication(options)
  await app.write('src/seats.ts', 'export const capacity=3')
  const two = await buildApplication(options)
  if (!Bun.deepEquals(one.manifest, two.manifest, true)) throw new Error('Expected unchanged reference IDs.')
  await using host = new ApplicationHost()
  await host.replace(one)
  const warmups = 10
  for (let i = 1; i <= metrics.replacements + warmups; i++) {
    const iteration = i - warmups
    if (iteration === 1 || (iteration > 1 && (iteration - 1) % 50 === 0))
      metrics.progress(
        `Replacing and draining application ${iteration} through ${Math.min(iteration + 49, metrics.replacements)} of ${metrics.replacements}`,
      )
    const result = i % 2 ? await switchGraph(host, two, 2, 3) : await switchGraph(host, one, 3, 2)
    if (result.revision !== i + 1) throw new Error('Unexpected revision sequence.')
    if (iteration > 0) {
      metrics.record('revisions.install', 'ms', result.install)
      metrics.record('revisions.drain', 'ms', result.drain)
    }
    if (iteration === 0 || iteration === metrics.replacements || (iteration > 0 && iteration % 25 === 0))
      await memory(metrics)
  }
  await host.close()
  if ((await host.fetch(new Request(origin))).status !== 503)
    throw new Error('Closed host still accepts requests.')
  await memory(metrics, true)
}
