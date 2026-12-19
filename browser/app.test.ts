/** Verify native DOM behavior in Chromium against separate Bun processes serving the example. */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { SourceMap } from 'node:module'

import { solid } from '@earthlings/solid-bun-plugin'
import { decodeResponse } from '@solidjs/web/server-functions/server'
import { type Browser, chromium, type Page } from 'playwright'

import { project, required, serve, sourceMap } from '../tests/project'
import { scenarios } from './behavior'
import type { View } from './view'

let browser: Browser
beforeAll(async () => {
  browser = await chromium.launch()
})
afterAll(async () => {
  await browser?.close()
})

async function tab() {
  const context = await browser.newContext()
  const page = await context.newPage()
  page.setDefaultTimeout(5000)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  return { page, errors, [Symbol.asyncDispose]: () => context.close() }
}

async function open(): Promise<View> {
  const client = await tab()
  const { page } = client
  return {
    visit: async (url, holdScript) => {
      if (holdScript) await hydrateButton(page, url, holdScript)
      else await page.goto(url)
    },
    reload: async () => {
      await page.reload()
    },
    click: (selector) => page.click(selector),
    fill: (selector, value) => page.fill(selector, value),
    read: (expression) => page.evaluate(expression),
    back: async () => {
      await page.goBack()
    },
    navigation: async (trigger) => {
      await Promise.all([page.waitForEvent('load'), trigger()])
    },
    errors: client.errors,
    [Symbol.asyncDispose]: client[Symbol.asyncDispose],
  }
}
scenarios(open)

test('one form POST carries the revalidated route query while the form tracks submission', async () => {
  await using app = await project()
  await app.copyExample()
  await using server = await serve(app.dir, 'full.ts')
  await using client = await tab()
  const { page } = client
  const calls: string[] = []
  page.on('request', (req) => {
    if (req.url().includes('/_server/data/')) calls.push(req.method())
  })
  await page.goto(server.url)
  const read = page.waitForResponse('**/_server/data/readSeats-*')
  await page.click('a[href="/seats"]')
  expect((await read).status()).toBe(200)
  expect(calls).toEqual(['GET'])
  const gate = Promise.withResolvers<void>()
  await page.route('**/_server/data/book-*', async (route) => {
    await gate.promise
    await route.continue()
  })
  const result = page.waitForResponse('**/_server/data/book-*')
  try {
    await page.click('button')
    await page.waitForSelector('form[aria-busy=true]')
    expect(await page.locator('#submissions').textContent()).toBe('0 submitted')
  } finally {
    gate.resolve()
  }
  const response = await result
  expect(response.status()).toBe(200)
  expect(response.request().headers()['x-single-flight']).toContain('true')
  expect(await response.text()).toContain('available[]')
  await page.waitForSelector('form:not([aria-busy=true])')
  await page.getByText('Last checked · 1').waitFor()
  expect(calls).toEqual(['GET', 'POST'])
  expect(client.errors).toEqual([])
})

async function reserve(page: Page, count: number) {
  const button = page.getByRole('button')
  await button.click()
  await button.filter({ hasText: `Reserve · ${count} left` }).waitFor()
  expect(await button.isDisabled()).toBe(count === 0)
}

/** The browser must call the disposer from the same module instance that mounted the tree. */
async function disposePage(script: string) {
  function ownsRoot(input: unknown): input is { dispose(): void } {
    return !!input && typeof input === 'object' && 'dispose' in input && typeof input.dispose === 'function'
  }
  const module: unknown = await import(new URL(script, location.href).href)
  if (!ownsRoot(module)) throw new TypeError('The browser entry has no disposer.')
  module.dispose()
}

test('mount updates both bindings on one button and disposal removes it', async () => {
  await using app = await project()
  await app.copyExample()
  await using server = await serve(app.dir, 'build.ts')
  await using client = await tab()
  const { page } = client
  await page.goto(server.url)
  const original = await page.waitForSelector('button')
  expect(await original.textContent()).toBe('Reserve · 2 left')
  await reserve(page, 1)
  await reserve(page, 0)
  await original.evaluate((node) => node.click())
  expect(
    await original.evaluate((node) => node === document.querySelector('button') && node.isConnected),
  ).toBe(true)
  expect(await original.textContent()).toBe('Reserve · 0 left')
  await page.evaluate(disposePage, '/client.js')
  await page.locator('button').waitFor({ state: 'detached' })
  expect(client.errors).toEqual([])
})

test('a Chromium exception maps to the authored expression inside minified JSX', async () => {
  await using app = await project()
  const source = `import {render} from '@solidjs/web'
    function Ticket(props) {
      return (
        <section>
          <p>{props.seat.toUpperCase()}</p>
        </section>
      )
    }
    render(()=> <Ticket/>,document.body)`
  await app.write('src/Ticket.tsx', source)
  const build = await Bun.build({
    entrypoints: [app.path('src/Ticket.tsx')],
    target: 'browser',
    sourcemap: 'linked',
    inputSourcemaps: true,
    minify: true,
    plugins: [solid({ generate: 'dom', sourceRoots: [app.dir] })],
  })
  const entry = build.outputs.find((file) => file.kind === 'entry-point')
  if (!entry?.sourcemap) throw new Error('Expected a mapped browser entry.')
  const map = new SourceMap(await sourceMap(entry.sourcemap))
  await using client = await tab()
  await client.page.route('http://localhost/ticket.js', async (route) =>
    route.fulfill({ body: await entry.text(), contentType: 'text/javascript' }),
  )
  const failure = client.page.waitForEvent('pageerror')
  await client.page.setContent(
    '<body><script type="module" src="http://localhost/ticket.js"></script></body>',
  )
  const error = await failure
  const frame = error.stack?.match(/ticket\.js:(\d+):(\d+)/)
  if (!frame) throw error
  const point = map.findEntry(Number(frame[1]) - 1, Number(frame[2]) - 1)
  expect(point).toMatchObject({
    originalLine: 4,
    originalColumn: source.split('\n')[4]?.indexOf('toUpperCase'),
  })
})

test('two clients share server inventory only through authorized function requests', async () => {
  await using app = await project()
  await app.copyExample()
  await using server = await serve(app.dir, 'functions.ts')
  await using first = await tab()
  await using other = await tab()
  const { page } = first
  await page.goto(server.url)
  const firstCall = page.waitForResponse('**/_server/data/*')
  await page.getByRole('button').click()
  const reply = await firstCall
  if (!reply.ok()) throw new Error(server.logs())
  expect(reply.status()).toBe(200)
  await page.getByText('1 left').waitFor()
  const req = reply.request()
  const headers = {
    origin: new URL(server.url).origin,
    'content-type': 'application/json',
    'X-Server-Function-Format': required(req.headers()['x-server-function-format'], 'server function format'),
  }
  const url = req.url()
  const data = req.postData() ?? ''
  expect(JSON.parse(data)).toEqual([1])
  expect((await other.page.request.post(url, { headers, data })).status()).toBe(403)
  expect(
    (
      await page.request.post(url, { headers: { ...headers, origin: 'https://other.invalid' }, data })
    ).status(),
  ).toBe(403)
  expect((await page.request.post(server.url + '_server/data/missing', { headers, data })).status()).toBe(404)
  const invalid = await page.request.post(url, { headers, data: JSON.stringify([-1]) })
  expect(invalid.status()).toBe(400)
  const response = await decodeResponse<Response>(
    new Response(new Uint8Array(await invalid.body()), {
      headers: invalid.headers(),
      status: invalid.status(),
    }),
  )
  expect(await response?.text()).toBe('Invalid seat count.')
  await other.page.goto(server.url)
  await other.page.getByRole('button').click()
  await other.page.getByText('0 left').waitFor()
  await page.getByRole('button').click()
  await page.getByText('Reservation failed').waitFor()
  expect([...first.errors, ...other.errors]).toEqual([])
})

/** Hold the client script until the browser has parsed the server node. */
async function hydrateButton(page: Page, url: string, script: string, override?: string) {
  const gate = Promise.withResolvers<void>()
  await page.route(script, async (route) => {
    await gate.promise
    if (override) await route.fulfill({ contentType: 'text/javascript', body: override })
    else await route.continue()
  })
  try {
    await page.goto(url, { waitUntil: 'commit' })
    const original = await page.waitForSelector('main button')
    expect(await original.textContent()).toBe('Reserve · 2 left')
    gate.resolve()
    await page.waitForLoadState()
    expect(await page.locator('button').count()).toBe(1)
    expect(await original.evaluate((node) => node === document.querySelector('main button'))).toBe(true)
    return original
  } finally {
    gate.resolve()
  }
}

test('hydration attaches to the server node before its first click', async () => {
  await using app = await project()
  await app.copyExample()
  await using server = await serve(app.dir, 'ssr.ts')
  await using client = await tab()
  const { page } = client
  const original = await hydrateButton(page, server.url, '**/hydrate.js')
  await original.click()
  await page.getByText('Reserve · 1 left').waitFor()
  await reserve(page, 0)
  expect(await original.evaluate((node) => node === document.querySelector('#root button'))).toBe(true)

  // A fresh mount can pass the same click checks. It must fail the identity check.
  await using mount = await serve(app.dir, 'build.ts')
  await page.route('**/client.js', async (route) =>
    route.fulfill({ response: await page.request.get(mount.url + 'client.js') }),
  )
  await page.evaluate(disposePage, '/hydrate.js')
  await page.evaluate(async () => {
    document.querySelector('#root')?.replaceChildren()
    await import(new URL('/client.js', location.href).href)
  })
  await reserve(page, 1)
  expect(await original.evaluate((node) => node === document.querySelector('#root button'))).toBe(false)
  expect(client.errors).toEqual([])
})

test('mismatched initial data changes the first reservation even with the same server button', async () => {
  await using app = await project()
  await app.copyExample()
  await using server = await serve(app.dir, 'ssr.ts')
  await app.write('src/seats.ts', 'export const capacity: number = 1')
  const clientBuild = await Bun.build({
    entrypoints: [app.path('src/hydrate.tsx')],
    target: 'browser',
    plugins: [solid({ generate: 'dom', hydratable: true, sourceRoots: [app.path('src')] })],
  })
  const entry = clientBuild.outputs[0]
  if (!entry) throw new Error('Expected a hydration script.')
  await using client = await tab()
  await hydrateButton(client.page, server.url, '**/hydrate.js', await entry.text())
  await reserve(client.page, 0)
  expect(client.errors).toEqual([])
})

test('router links transfer the active state without replacing the shared navigation', async () => {
  await using app = await project()
  await app.copyExample()
  await using server = await serve(app.dir, 'ssr.ts', '--router')
  await using client = await tab()
  await using other = await tab()
  const { page } = client
  const [deep, home] = await Promise.all([page.goto(server.url + 'seats'), other.page.goto(server.url)])
  expect(await deep?.text()).toContain('<button')
  expect(await home?.text()).toContain('Box office')
  const nav = await page.waitForSelector('nav')
  const active = page.locator('a[aria-current="page"]')
  expect(await active.textContent()).toBe('Seats')
  await page.getByText('Home').click()
  await page.getByRole('heading', { name: 'Box office' }).waitFor()
  expect(page.url()).toBe(server.url)
  expect(await active.textContent()).toBe('Home')
  expect(await nav.evaluate((node) => document.querySelector('nav') === node)).toBe(true)
  await page.goBack()
  await reserve(page, 1)
  expect(await active.textContent()).toBe('Seats')
  expect(await other.page.getByRole('heading').textContent()).toBe('Box office')
  expect([...client.errors, ...other.errors]).toEqual([])
})

/** Wait for Bun to report the invalid attribute before sending the repair. */
async function invalidEdit(
  app: Awaited<ReturnType<typeof project>>,
  server: Awaited<ReturnType<typeof serve>>,
  source: string,
  picker: string,
) {
  await app.write(source, picker.replace('onClick', 'on:click'))
  const deadline = performance.now() + 5000
  while (!server.logs().includes('on:click') && performance.now() < deadline) await Bun.sleep(30)
  expect(server.logs()).toContain('on:click')
}

test('the development host reloads a change and recovers after a compiler error', async () => {
  await using app = await project()
  await app.copyExample()
  await using server = await serve(app.dir, 'dev.ts')
  await using client = await tab()
  const { page } = client
  const source = 'src/SeatPicker.tsx'
  const picker = await Bun.file(app.path(source)).text()
  await page.goto(server.url)
  await reserve(page, 1)
  const navigation = page.waitForEvent('framenavigated', (frame) => frame === page.mainFrame())
  await app.write(source, picker.replace('Reserve', 'Book'))
  await navigation
  await page.getByRole('button', { name: 'Book · 2 left' }).waitFor()
  await invalidEdit(app, server, source, picker)
  await app.write(source, picker.replace('Reserve', 'Claim'))
  const repaired = page.getByRole('button', { name: 'Claim · 2 left' })
  await repaired.click()
  await page.getByRole('button', { name: 'Claim · 1 left' }).waitFor()
  await app.write('src/seats.ts', 'export const capacity: number = 3')
  await page.getByRole('button', { name: 'Claim · 3 left' }).waitFor()
})

test('Solid refresh retains a sibling signal across edits and reloads when a component disappears', async () => {
  await using app = await project()
  await app.copyExample()
  const file = 'src/SeatPicker.tsx'
  const picker =
    (await Bun.file(app.path(file)).text()).replace(
      'const [remaining',
      `
    const count = step => document.body.dataset.active = String(Number(document.body.dataset.active ?? 0) + step)
    count(1)
    onCleanup(()=>count(-1))
    const [remaining`,
    ) + '\nimport {onCleanup} from "solid-js"'
  await app.write(file, picker + '\nexport function Extra(){return <i/>}')
  await using server = await serve(app.dir, 'dev.ts', '--refresh')
  await using client = await tab()
  const { page } = client
  await page.goto(server.url)
  const input = await page.waitForSelector('input')
  await input.fill('Alex')
  await page.getByText('Alex').waitFor()
  let navigations = 0
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) navigations++
  })
  for (let i = 0; i < 10; i++) {
    await app.write(file, picker.replace('Reserve', `Book ${i}`) + '\nexport function Extra(){return <i/>}')
    const button = page.getByRole('button', { name: `Book ${i} · 2 left` })
    await button.click()
    await page.getByText(`Book ${i} · 1 left`).waitFor()
    expect(await page.locator('output').textContent()).toBe('Alex')
    expect(await input.evaluate((node) => node.isConnected)).toBe(true)
    expect(await page.locator('body').getAttribute('data-active')).toBe('1')
  }
  expect(navigations).toBe(0)
  const reload = page.waitForEvent('framenavigated', (frame) => frame === page.mainFrame())
  await app.write(file, picker)
  await reload
  await reserve(page, 1)
  await invalidEdit(app, server, file, picker)
  await page
    .locator('bun-hmr')
    .getByText(/on:click/)
    .first()
    .waitFor()
  await app.write(file, picker.replace('Reserve', 'Repaired'))
  await page.getByText('Repaired · 2 left').click()
  await page.getByText('Repaired · 1 left').waitFor()
  expect(await page.locator('body').getAttribute('data-active')).toBe('1')
  // Re-exporting the last component leaves no new local registry to accept the old patch.
  await app.write('src/Replacement.tsx', picker.replace('Reserve', 'Replacement'))
  const fallback = page.waitForEvent('framenavigated', (frame) => frame === page.mainFrame())
  await app.write(file, 'export {SeatPicker} from "./Replacement"')
  await fallback
  await page.getByText('Replacement · 2 left').click()
  await page.getByText('Replacement · 1 left').waitFor()
  expect(client.errors).toEqual([])
})
