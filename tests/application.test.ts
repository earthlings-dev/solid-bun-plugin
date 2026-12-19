/** A revision must isolate process-wide Solid registrations as well as ordinary modules. */
import { expect, test } from 'bun:test'

import { buildApplication, loadApplication } from '@earthlings/solid-bun-plugin/application'
import { ApplicationHost } from '@earthlings/solid-bun-plugin/revisions'
import { serveApplication } from '@earthlings/solid-bun-plugin/server'

import { project, required } from './project'

type Project = Awaited<ReturnType<typeof project>>

test('a paired build protects renderer selection from conflicting package conditions', async () => {
  await expect(
    buildApplication({
      client: './example/src/client.tsx',
      server: './example/src/server.tsx',
      conditions: ['browser'],
    }),
  ).rejects.toThrow('additional export conditions')
})

test('the shell precedes data, concurrent requests keep their headers, and disconnects dispose the view', async () => {
  await using app = await project()
  await app.write('src/client.ts', 'export const ready=true')
  await app.write(
    'src/server.tsx',
    `
    import {getRequestEvent,httpHeader,httpStatus} from '@solidjs/web'
    import {createMemo,onCleanup,Loading} from 'solid-js'
    const gates=new Map()
    const disposed=new Set()
    export default {
      api(request){
        const id=new URL(request.url).searchParams.get('id')
        if(request.method==='POST')gates.get(id)?.resolve()
        return Response.json(disposed.has(id))
      },
      render(){
        const path=new URL(getRequestEvent().request.url).pathname.slice(1)
        if(path==='redirect'){httpStatus(307);httpHeader('Location','/other');return <div/>}
        httpHeader('X-Page',path)
        const gate=Promise.withResolvers()
        gates.set(path,gate)
        onCleanup(()=>disposed.add(path))
        const data=createMemo(async()=>{
          await gate.promise
          const event = getRequestEvent()
          if(path==='late')event.response.headers.set('Location','/other')
          return 'released-'+new URL(event.request.url).pathname.slice(1)
        })
        return <><h1>Shell</h1><Loading fallback={<span>Waiting</span>}><p>{data()}</p></Loading></>
      }
    }`,
  )
  using server = serveApplication(await loadApplication(await build(app)), { port: 0 })
  const request = (path: string, init?: RequestInit) => fetch(new URL(path, server.url), init)
  const redirect = await request('redirect', { redirect: 'manual' })
  expect(redirect.status).toBe(307)
  expect(redirect.headers.get('location')).toBe('/other')
  const abort = new AbortController()
  const [left, right] = await Promise.all([request('left'), request('right', { signal: abort.signal })])
  expect(left.headers.get('x-page')).toBe('left')
  expect(right.headers.get('x-page')).toBe('right')
  const reader = required(left.body, 'streaming page').getReader()
  const first = new TextDecoder().decode((await reader.read()).value)
  expect(first).toContain('Waiting')
  expect(first).not.toContain('released-left')
  const state = async () => {
    const disposed: unknown = await (await request('api/state?id=right')).json()
    if (typeof disposed !== 'boolean') throw new TypeError('Expected a boolean disposal state.')
    return disposed
  }
  expect(await state()).toBe(false)
  abort.abort()
  const deadline = performance.now() + 1500
  while (!(await state()) && performance.now() < deadline) await Bun.sleep(10)
  expect(await state()).toBe(true)
  await request('api/release?id=left', { method: 'POST' })
  let rest = ''
  const decoder = new TextDecoder()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    rest += decoder.decode(value, { stream: true })
  }
  reader.releaseLock()
  expect(rest).toContain('released-left')
  expect(rest).not.toContain('released-right')
  // The shell has already committed the HTTP headers. Solid must redirect in the remaining HTML.
  const late = await request('late', { redirect: 'manual' })
  expect(late.status).toBe(200)
  expect(late.headers.has('location')).toBe(false)
  await request('api/release?id=late', { method: 'POST' })
  expect(await late.text()).toContain('window.location="/other"')
})

function office(app: Project) {
  return {
    client: app.path('src/full-client.tsx'),
    server: app.path('src/full-server.tsx'),
    pages: app.path('src/pages'),
    sourceRoots: [app.path('src')],
    packages: ['@solidjs/router'],
    conditions: ['solid'],
  }
}

test('only the browser artifact set is public and each route uses its emitted entry and stylesheet', async () => {
  await using app = await project()
  await app.copyExample()
  const pair = await buildApplication({
    ...office(app),
    minify: true,
    sourcemap: 'linked',
  })
  expect(pair.manifest.map((fn) => fn.name).sort()).toEqual(['book', 'readSeats', 'watchSeats'])
  const host = await loadApplication(pair)
  const get = async (path: string) => host.fetch(new Request(new URL(path, 'http://localhost/')))
  const seats = await (await get('seats')).text()
  const home = await (await get('/')).text()
  expect(seats).toContain(required(pair.assets.scripts[0], 'entry script'))
  expect(seats).toContain('rel="modulepreload"')
  expect(seats.match(/rel="stylesheet"/g)).toHaveLength(2)
  expect(home.match(/rel="stylesheet"/g)).toHaveLength(1)
  for (const file of pair.client.outputs) {
    const path = required(file.path.split('/').at(-1), 'asset name')
    const response = await get('assets/' + path)
    expect(response.status).toBe(file.kind === 'sourcemap' ? 404 : 200)
    const text = await file.text()
    expect(text).not.toContain('Not enough seats in server inventory.')
    expect(text).not.toContain(process.cwd())
    if (file.kind !== 'sourcemap') expect((await response.text()) === text).toBe(true)
  }
  for (const path of [
    'missing',
    'assets/handler.js',
    'assets/.env',
    'dist/handler.js',
    'solid-server-functions.mjs',
  ])
    expect((await get(path)).status).toBe(404)
})

test('an application must supply admission policy for its registered functions', async () => {
  await using app = await project()
  await declareRead(app, "export async function read(){return 'private'}")
  await app.write('src/server.tsx', 'export default {render:()=><h1>Page</h1>}')
  await expect(loadApplication(await build(app))).rejects.toThrow('authorize')
})

test('denied requests leave the operation counter unchanged', async () => {
  await using app = await project()
  await using host = new ApplicationHost()
  await declareRead(
    app,
    `let calls=0
  export async function read(){return 'calls-'+(++calls)}`,
  )
  await app.write(
    'src/server.tsx',
    `export default {
    authorize(request){
      const policy=request.headers.get('X-Policy')
      if(policy==='challenge')return new Response('Identify yourself',{status:401})
      return policy==='approved'
    },
    render:()=> <main/>
  }`,
  )
  const page = await build(app)
  await host.replace(page)
  const id = required(page.manifest[0], 'private operation').id
  const denied = await call(host, id)
  expect(denied.status).toBe(403)
  await denied.body?.cancel()
  const challenge = await call(host, id, 'challenge')
  expect(challenge.status).toBe(401)
  expect(await challenge.text()).toBe('Identify yourself')
  expect(await (await call(host, id, 'approved')).text()).toContain('calls-1')
})

test('nested pages share layouts and competing route definitions fail the build', async () => {
  await using app = await project()
  await app.copyExample()
  const options = office(app)
  await app.write(
    'src/pages/events/_layout.tsx',
    'export default function Layout(props){return <article>Schedule {props.children}</article>}',
  )
  await app.write(
    'src/pages/events/[id].tsx',
    'export default function Event(props){return <strong>{props.params.id}</strong>}',
  )
  await app.write('src/pages/events/index.tsx', 'export default function Events(){return <h2>All dates</h2>}')
  const host = await loadApplication(await buildApplication(options))
  const page = async (path: string) => (await host.fetch(new Request('http://localhost/' + path))).text()
  expect(await page('events')).toContain('All dates')
  const event = await page('events/314')
  expect(event).toContain('Schedule')
  expect(event).toContain('314</strong>')
  await app.write('src/pages/events/[name].tsx', 'export default function Conflict(){return <b/>}')
  await expect(buildApplication(options)).rejects.toThrow('Ambiguous route')
})

test('retirement disconnects a live query so its graph can drain', async () => {
  await using app = await project()
  await app.copyExample()
  await using host = new ApplicationHost()
  const officeBuild = await buildApplication(office(app))
  await host.replace(officeBuild)
  const id = required(
    officeBuild.manifest.find((entry) => entry.name === 'watchSeats'),
    'watchSeats',
  ).id
  const request = new Request('http://localhost/_server/live/' + encodeURIComponent(id), {
    headers: { origin: 'http://localhost', 'X-Server-Function-Format': '8' },
  })
  const response = await host.fetch(request)
  const reader = required(response.body, 'live query stream').getReader()
  try {
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    expect((await reader.read()).done).toBe(false)
    const { drained } = await host.replace(officeBuild)
    const readToEnd = async () => {
      for (;;) if ((await reader.read()).done) return
    }
    await expect(readToEnd()).rejects.toMatchObject({ name: 'AbortError' })
    await drained
    expect(await (await host.fetch(new Request('http://localhost/api/count'))).json()).toBe(2)
  } finally {
    await reader.cancel().catch((error: unknown) => {
      if (!(error instanceof DOMException && error.name === 'AbortError')) throw error
    })
    reader.releaseLock()
  }
})

test('retiring a graph stops its listener after the last reader cancels', async () => {
  await using app = await project()
  await using host = new ApplicationHost()
  const one = await candidate(
    app,
    'old',
    `
    start(){globalThis.resource=Bun.serve({hostname:'127.0.0.1',port:0,fetch:()=>new Response('live')})},
    api(){return new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array([1]))}}),
      {headers:{'X-Owned':globalThis.resource.url.href}})}
  `,
  )
  await host.replace(one)
  const response = await host.fetch(new Request('http://localhost/api/resource'))
  const url = required(response.headers.get('x-owned'), 'graph listener URL')
  const next = await host.replace(await candidate(app, 'new'))
  expect(await (await fetch(url, { keepalive: false })).text()).toBe('live')
  await required(response.body, 'resource stream').cancel()
  await next.drained
  await expect(fetch(url, { keepalive: false })).rejects.toThrow()
})

function build(app: Project) {
  return buildApplication({
    client: app.path('src/client.ts'),
    server: app.path('src/server.tsx'),
    sourceRoots: [app.path('src')],
  })
}

async function declareRead(app: Project, operation: string) {
  await app.write('src/actions.ts', `'use server';${operation}`)
  await app.write('src/client.ts', `export {read} from './actions'`)
}

async function candidate(app: Project, label: string, start = '') {
  await declareRead(app, `export async function read(){return '${label}'}`)
  await app.write(
    'src/server.tsx',
    `export default {authorize:()=>true,render:()=><article>${label}</article>,${start}}`,
  )
  return build(app)
}

function call(host: ApplicationHost, id: string, policy = '') {
  return host.fetch(
    new Request('http://localhost/_server/data/' + encodeURIComponent(id), {
      method: 'POST',
      headers: {
        origin: 'http://localhost',
        'content-type': 'application/json',
        'X-Server-Function-Format': '8',
        'X-Policy': policy,
      },
      body: '[]',
    }),
  )
}

test('a closing host waits for the pending initializer without publishing its handlers', async () => {
  await using app = await project()
  await using host = new ApplicationHost()
  const active = await candidate(app, 'active')
  await host.replace(active)
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  using gate = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch() {
      started.resolve()
      await release.promise
      return new Response(null)
    },
  })
  const next = await candidate(app, 'candidate', `async start(){await fetch('${gate.url.href}')}`)
  const installing = host.replace(next)
  try {
    await started.promise
    await expect(host.replace(active)).rejects.toThrow('busy')
    expect(await (await call(host, required(active.manifest[0], 'active operation').id)).text()).toContain(
      'active',
    )
    const closing = host.close()
    expect(host.close()).toBe(closing)
    expect((await host.fetch(new Request('http://localhost/'))).status).toBe(503)
    expect(Bun.peek.status(closing)).toBe('pending')
  } finally {
    release.resolve()
  }
  await expect(installing).rejects.toThrow('closed during startup')
  await host.close()
  expect((await host.fetch(new Request('http://localhost/'))).status).toBe(503)
})

test('failed and removed registrations cannot affect another revision', async () => {
  await using app = await project()
  await using host = new ApplicationHost()
  const a = await candidate(app, 'first')
  const id = required(a.manifest[0], 'first operation').id
  await host.replace(a)
  expect(await (await call(host, id)).text()).toContain('first')
  const b = await candidate(app, 'failed', `start(){throw new Error('failed candidate')}`)
  expect(b.manifest[0]?.id).toBe(id)
  await expect(host.replace(b)).rejects.toThrow('failed candidate')
  expect(await (await call(host, id)).text()).toContain('first')
  const c = await candidate(app, 'third')
  await host.replace(c)
  expect(await (await call(host, id)).text()).toContain('third')
  await app.write('src/actions.ts', `'use server';export async function other(){return 'new'}`)
  await app.write('src/client.ts', `export {other} from './actions'`)
  await host.replace(await build(app))
  const missing = await call(host, id)
  expect(missing.status).toBe(404)
  await missing.body?.cancel()
})

test('a streaming response pins its graph through the final read', async () => {
  await using app = await project()
  await using host = new ApplicationHost()
  await host.replace(
    await candidate(
      app,
      'old',
      `api(){return new Response(new ReadableStream({
    start(out){out.enqueue(new TextEncoder().encode('old-'));out.enqueue(new TextEncoder().encode('end'));out.close()}
  }))}`,
    ),
  )
  const response = await host.fetch(new Request('http://localhost/api/slow'))
  const next = await host.replace(await candidate(app, 'new'))
  expect(next.revision).toBe(2)
  const html = await host.fetch(new Request('http://localhost/'))
  expect(await html.text()).toContain('new</article>')
  expect(Bun.peek.status(next.drained)).toBe('pending')
  expect(await response.text()).toBe('old-end')
  await next.drained
  await host.close()
  expect((await host.fetch(new Request('http://localhost/'))).status).toBe(503)
  await expect(host.replace(await build(app))).rejects.toThrow('closing')
})
