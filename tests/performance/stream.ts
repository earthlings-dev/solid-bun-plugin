/** Run the renderer in its own process so its RSS excludes the load generator. */
import { project, required, serve } from '../project'
import { streamingServer } from '../streaming'
import { type Measurements, now, repeat } from './measure'

const holdMs = 30

async function shell(url: string, id: string, signal: AbortSignal) {
  const start = now()
  const response = await fetch(url + id, { signal })
  if (!response.ok || response.headers.get('x-page') !== id) throw new Error('Wrong request scope for ' + id)
  const reader = required(response.body, 'page stream').getReader()
  const decoder = new TextDecoder()
  let first = ''
  let ttfb: number | undefined
  while (!first.includes('Waiting')) {
    const part = await reader.read()
    if (part.done) throw new Error('Missing loading shell for ' + id)
    ttfb ??= now() - start
    first += decoder.decode(part.value, { stream: true })
  }
  if (first.includes('released-')) throw new Error('Delayed content arrived in the shell.')
  reader.releaseLock()
  return { id, start, ttfb: required(ttfb, 'first byte'), body: required(response.body, 'remaining body') }
}

async function release(url: string, page: Awaited<ReturnType<typeof shell>>, signal: AbortSignal) {
  const reply = await fetch(url + 'api/release?id=' + page.id, { method: 'POST', signal })
  if (!reply.ok) throw new Error('Failed to release ' + page.id)
  await reply.bytes()
  const decoder = new TextDecoder()
  let body = ''
  for await (const chunk of page.body) body += decoder.decode(chunk, { stream: true })
  body += decoder.decode()
  const elapsed = now() - page.start
  if (!body.includes('released-' + page.id)) throw new Error('Missing delayed result for ' + page.id)
  return elapsed
}

async function disposed(url: string, id: string, signal: AbortSignal) {
  const response = await fetch(url + 'api/state?id=' + id, { signal })
  const state: unknown = await response.json()
  if (!response.ok || typeof state !== 'boolean') throw new Error('Unable to observe disposal for ' + id)
  return state
}

async function cleanup(url: string, id: string, start: number, signal: AbortSignal) {
  while (!(await disposed(url, id, signal))) await Bun.sleep(1)
  return now() - start
}

export async function streaming(metrics: Measurements) {
  metrics.progress('Starting the delayed SSR server')
  await using app = await project()
  await app.copyExample()
  await app.write('src/full-server.tsx', streamingServer)
  await app.write('src/full-client.tsx', 'export const ready=true')
  await using server = await serve(app.dir, 'full.ts')
  const { url } = server
  for (const concurrency of [1, 8, 32]) {
    const name = `stream.${concurrency}`
    metrics.progress(`Measuring ${concurrency} simultaneous responses, a ${holdMs} ms hold, and cancellation`)
    await repeat(metrics.runs, async (index) => {
      const deadline = AbortSignal.timeout(10000)
      const requests = new AbortController()
      const signal = AbortSignal.any([requests.signal, deadline])
      const ids = Array.from({ length: concurrency }, (_, i) => `page-${i}-end`)
      try {
        const pages = await Promise.all(ids.map((id) => shell(url, id, signal)))
        const rss: unknown = await (await fetch(url + 'api/memory', { signal })).json()
        if (typeof rss !== 'number' || rss <= 0) throw new Error('Missing server memory sample.')
        await Bun.sleep(holdMs)
        const complete = await Promise.all(pages.map((page) => release(url, page, signal)))
        const pending = await Promise.all(ids.map((id) => shell(url, id, signal)))
        const states = await Promise.all(ids.map((id) => disposed(url, id, signal)))
        if (states.some(Boolean)) throw new Error('A delayed page was disposed before cancellation.')
        const start = now()
        requests.abort()
        const cancelled = await Promise.all(pending.map((page) => cleanup(url, page.id, start, deadline)))
        if (index) {
          metrics.record(name + '.firstByte', 'ms', ...pages.map((page) => page.ttfb))
          metrics.record(name + '.complete', 'ms', ...complete)
          metrics.record(name + '.abortToDispose', 'ms', ...cancelled)
          metrics.record(name + '.pendingRSS', 'bytes', rss)
        }
      } finally {
        requests.abort()
      }
    })
  }
}
