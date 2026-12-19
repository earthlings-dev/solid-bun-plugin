/** Verify native DOM behavior in Chromium against separate Bun processes serving the example. */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { SourceMap, type SourceMapPayload } from 'node:module'

import { solid } from '@earthlings/solid-bun-plugin'
import { reactiveScript } from '@earthlings/solid-bun-plugin/reactivescript'
import { tsrx } from '@earthlings/solid-bun-plugin/tsrx'
import { decodeResponse } from '@solidjs/web/server-functions/server'
import type { BunPlugin } from 'bun'
import { type Browser, chromium, type Page } from 'playwright'

import { execute, project, serve } from '../tests/project'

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

async function reserve(page: Page, count: number) {
  const button = page.getByRole('button')
  await button.click()
  await button.filter({ hasText: `Reserve · ${count} left` }).waitFor()
  expect(await button.isDisabled()).toBe(count === 0)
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
  await page.evaluate(async () => {
    const module = (await import(
      new URL('/client.js', location.href).href
    )) as typeof import('../example/src/client')
    module.dispose()
  })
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
  const map = new SourceMap((await entry.sourcemap.json()) as SourceMapPayload)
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
    'X-Server-Function-Format': req.headers()['x-server-function-format']!,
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
  await page.evaluate(async () => {
    const hydrated = (await import(
      new URL('/hydrate.js', location.href).href
    )) as typeof import('../example/src/hydrate')
    hydrated.dispose()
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
  const deadline = Date.now() + 5000
  while (!server.logs().includes('on:click') && Date.now() < deadline) await Bun.sleep(30)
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
    await app.write(file, picker.replace('Reserve', 'Book ' + i) + '\nexport function Extra(){return <i/>}')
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

test('a hot edit waits for Solid to release the pending hydration boundary', async () => {
  await using app = await project()
  await app.copyExample()
  await using ssr = await serve(app.dir, 'ssr.ts')
  const html = await (await fetch(ssr.url)).text()
  await app.write('dev.html', html.replace('/hydrate.js', './src/hydrate.tsx'))
  await app.write(
    'solid-client.ts',
    `import {solid} from '@earthlings/solid-bun-plugin'
    export default solid({generate:'dom',hydratable:true,dev:true,refresh:true})`,
  )
  const entry = await Bun.file(app.path('src/hydrate.tsx')).text()
  // This is the same pending-boundary counter that delays refresh during streaming hydration.
  await app.write(
    'src/hydrate.tsx',
    `import {sharedConfig} from 'solid-js/internal'
    function hold(){
      const release=sharedConfig.holdHydration()
      document.body.dataset.claiming=String(sharedConfig.isHydrationInProgress())
      document.addEventListener('release',release,{once:true})
      return <SeatPicker/>
    }
    ${entry.replace('() => <SeatPicker />', 'hold')}`,
  )
  await using server = await serve(app.dir, 'dev.ts')
  await using client = await tab()
  const { page } = client
  await page.goto(server.url)
  await page.waitForSelector('body[data-claiming=true]')
  const old = await page.waitForSelector('main button')
  const file = 'src/SeatPicker.tsx'
  const view = await Bun.file(app.path(file)).text()
  await app.write(file, view.replace('Reserve', 'Select') + '\ndocument.body.dataset.evaluated="yes"')
  await page.waitForSelector('body[data-evaluated=yes]')
  expect(await old.evaluate((node) => node.isConnected)).toBe(true)
  expect(await old.textContent()).toBe('Reserve · 2 left')
  await page.evaluate(() => document.dispatchEvent(new Event('release')))
  await page.getByText('Select · 2 left').click()
  await page.getByText('Select · 1 left').waitFor()
  expect(await page.locator('main button').count()).toBe(1)
  expect(client.errors).toEqual([])
})

/** Serve the emitted sheet and script separately, exactly as a host using Bun.build must do. */
async function styledPage(entry: string, plugin: BunPlugin, markup = '') {
  const build = async () => {
    const result = await Bun.build({ entrypoints: [entry], plugins: [plugin], target: 'browser' })
    const css = result.outputs.find((file) => file.path.endsWith('.css'))
    const js = result.outputs.find((file) => file.path.endsWith('.js'))
    if (!css || !js) throw new Error('Expected both script and stylesheet artifacts.')
    return { css, js }
  }
  let files = await build()
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    routes: {
      '/': () =>
        new Response(
          `<!doctype html><link rel="stylesheet" href="/main.css"><main>${markup}</main><span class="seat">Outside</span><script type="module" src="/main.js"></script>`,
          { headers: { 'content-type': 'text/html; charset=utf-8' } },
        ),
      '/main.css': () => new Response(files.css),
      '/main.js': () => new Response(files.js),
    },
  })
  return {
    url: server.url.href,
    async rebuild() {
      files = await build()
    },
    [Symbol.asyncDispose]: () => server.stop(true),
  }
}

test('TSRX scopes styles to the component and updates them after a style-only rebuild', async () => {
  await using app = await project()
  const label = (weight: number) => `export function SeatStatus(props: { left: number }) @{
    <>
      <style>.seat { font-weight: ${weight} }</style>
      <span class="seat">{props.left} left</span>
    </>
  }`
  await app.write('label.tsrx', label(700))
  await app.write(
    'main.js',
    `import {render} from '@solidjs/web'
    import {SeatStatus} from './label.tsrx'
    render(() => SeatStatus({left:2}),document.querySelector('main'))`,
  )
  await using server = await styledPage(
    app.path('main.js'),
    tsrx({ generate: 'dom', sourceRoots: [app.dir] }),
  )
  await using client = await tab()
  const weight = (text: string) =>
    client.page.getByText(text).evaluate((node) => getComputedStyle(node).fontWeight)
  await client.page.goto(server.url)
  expect(await weight('2 left')).toBe('700')
  expect(await weight('Outside')).toBe('400')
  await app.write('label.tsrx', label(900))
  await server.rebuild()
  await client.page.reload()
  expect(await weight('2 left')).toBe('900')
  expect(client.errors).toEqual([])
})

test.each([false, true])(
  'ReactiveScript uses dependency styles and live state with hydratable set to %s',
  async (hydratable) => {
    await using app = await project()
    await app.write(
      'picker.rx',
      `export component Picker() {
    source reserved := 0
    left = 2 - reserved
    <style>.seat { color: rgb(31, 44, 99) }</style>
    <button class="seat" disabled={left === 0} onClick={() => { reserved := reserved + 1 }}>Reserve · {left} left</button>
  }`,
    )
    await app.write(
      'app.rx',
      `import { Picker } from "./picker.rx"
    export default component App() {
      <Picker />
    }`,
    )
    await app.write(
      'main.js',
      `import { createApp } from '@reactivescript/runtime'
    import main from './app.rx'
    const app = createApp({root:document.querySelector('main')})
    app.mount(main(app), ${hydratable})`,
    )
    const entries = [app.path('app.rx')]
    let markup = ''
    if (hydratable) {
      await app.write(
        'server.js',
        `import { createApp, generateHydrationScript } from '@reactivescript/runtime'
      import main from './app.rx'
      const app = createApp()
      let text = generateHydrationScript()
      export default await new Promise(resolve => {
        app.stream(main(app), {write(chunk) { text += chunk }, end(){ resolve(text) }})
      })`,
      )
      const result = await execute(
        await Bun.build({
          entrypoints: [app.path('server.js')],
          target: 'bun',
          plugins: [reactiveScript({ generate: 'ssr', hydratable, entries })],
        }),
      )
      if (typeof result !== 'string') throw new Error('Expected server markup.')
      markup = result
    }
    await using server = await styledPage(
      app.path('main.js'),
      reactiveScript({ generate: 'dom', hydratable, entries }),
      markup,
    )
    await using client = await tab()
    if (hydratable) await hydrateButton(client.page, server.url, '**/main.js')
    else await client.page.goto(server.url)
    expect(client.errors).toEqual([])
    expect(await client.page.getByRole('button').evaluate((node) => getComputedStyle(node).color)).toBe(
      'rgb(31, 44, 99)',
    )
    await reserve(client.page, 1)
    await reserve(client.page, 0)
  },
)
