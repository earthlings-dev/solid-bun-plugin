/** Verify the comparison workloads independently of the timer and report writer. */
import { afterAll, beforeAll, expect, test } from 'bun:test'

import { type Browser, chromium } from 'playwright'

import { developmentGraph } from '../tests/performance/browser'
import { readInventory, references } from '../tests/performance/http'
import {
  builders,
  buildTarget,
  checkMappedScript,
  graphSizes,
  prepareGraph,
  prepareOffice,
  startHost,
  startVite,
} from '../tests/performance/targets'
import { type Toolchain, toolchain } from '../tests/performance/toolchain'
import { project, serve, sourceMap } from '../tests/project'
import { office } from './behavior'
import { chromiumView, webkitView } from './drivers'
import { until } from './view'

const webkit = process.env['COMPARE_ENGINE'] === 'webview'
let browser: Browser | undefined
let tools: Toolchain

function open() {
  if (webkit) return webkitView()
  if (!browser) throw new Error('Chromium is unavailable.')
  return chromiumView(browser)
}
beforeAll(async () => {
  tools = (await toolchain()).tools
  if (!webkit) browser = await chromium.launch()
  await using view = await open()
  await view.visit('about:blank')
  const userAgent = await view.read('navigator.userAgent')
  expect(userAgent).toContain('AppleWebKit')
  expect(String(userAgent).includes('Chrome/')).toBe(!webkit)
})
afterAll(async () => {
  await browser?.close()
})

test('both refresh hosts update one leaf without replacing its sibling', async () => {
  for (const builder of builders) {
    await using app = await project()
    const edit = await developmentGraph(app, 4)
    await using server =
      builder === 'vite' ? await startVite(app, tools) : await serve(app.dir, 'dev.ts', '--refresh')
    await using view = await open()
    await view.visit(server.url)
    await until(view, 'document.querySelector("#lineup button")?.textContent', 'Reserve · 2 left')
    await view.fill('input', 'Alex')
    await view.read('window.saved=document.querySelector("input"),true')
    await edit(1)
    await until(view, 'document.querySelector("#lineup button")?.textContent', 'Edited-1- · 2 left')
    expect(await view.read('window.saved===document.querySelector("input")')).toBe(true)
    expect(await view.read('document.querySelector("output").textContent')).toBe('Alex')
    expect(server.logs().match(/compiled-leaf picker0\.tsx/g)?.length).toBeGreaterThanOrEqual(2)
    expect(view.errors).toEqual([])
  }
}, 30000)

test('Solid attributes a real update and emits performance tracks in both development hosts', async () => {
  for (const builder of builders) {
    await using app = await project()
    await app.copyExample()
    await app.write('index.html', await Bun.file(app.path('dev.html')).text())
    const entry = 'src/development.tsx'
    await app.write(
      entry,
      `import { OBSERVE } from '@solidjs/signals'
      window.emitFinding=()=>OBSERVE.diagnostics.emit({code:'STRICT_READ_UNTRACKED',kind:'strict-read',severity:'info',message:'Observation probe'})
      ${await Bun.file(app.path(entry)).text()}`,
    )
    await using server =
      builder === 'vite'
        ? await startVite(app, tools, true)
        : await serve(app.dir, 'dev.ts', '--refresh', '--tools')
    await using view = await open()
    await view.visit(server.url)
    await until(view, 'document.querySelector("button")?.textContent', 'Reserve · 2 left')
    await view.read(`(()=>{
      window.solidTracks=[]
      const observer=new PerformanceObserver(list=>{
        for(const entry of list.getEntries())if(entry.detail?.devtools)window.solidTracks.push(entry.name)
      })
      observer.observe({entryTypes:['measure']})
      window.__SOLID_DIAGNOSTICS__.begin()
      window.emitFinding()
      return true
    })()`)
    await view.click('button')
    await until(view, 'document.querySelector("button").textContent', 'Reserve · 1 left')
    await until(view, 'window.solidTracks.length>0')
    const capture = await view.read(`(()=>{
      const result=window.__SOLID_DIAGNOSTICS__.end()
      return {diagnostics:result.diagnostics.some(event=>event.message==='Observation probe'),reruns:result.attribution.reruns}
    })()`)
    expect(capture).toMatchObject({ diagnostics: true })
    expect(JSON.stringify(capture)).toContain('remaining')
    expect(await view.read('window.__SOLID_DIAGNOSTICS__.active()')).toBe(false)
    expect(view.errors).toEqual([])
  }
}, 30000)

test('both production applications hydrate the routed office and update two sessions', async () => {
  await using app = await project()
  await prepareOffice(app)
  const entry = 'src/full-client.tsx'
  await app.write(
    entry,
    `import {onHydrationEnd} from 'solid-js'
    const button=document.querySelector('#root button')
    ${await Bun.file(app.path(entry)).text()}
    onHydrationEnd(()=>{window.claimed=!!button && button===document.querySelector('#root button')})`,
  )
  for (const builder of builders) {
    await buildTarget(app, tools, builder, 'office')
    await using server = await startHost(app, tools, builder)
    const endpoints = await references(app, builder, server.url)
    await readInventory(endpoints.read, 2)
    expect((await fetch(server.url + 'unknown')).status).toBe(404)
    {
      await using view = await open()
      await view.visit(server.url + 'seats')
      await until(view, 'window.claimed')
      expect(view.errors).toEqual([])
    }
    await office(open, server.url)
    await readInventory(endpoints.read, 0)
  }
}, 30000)

test('all three HTTP adapters serve the same server entry for both office routes', async () => {
  await using app = await project()
  await prepareOffice(app)
  await buildTarget(app, tools, 'vite', 'office')
  for (const adapter of ['fetch', 'bunHttp', 'nodeHttp'] as const) {
    await using server = await startHost(app, tools, adapter)
    for (const [path, title] of [
      ['', 'Box office'],
      ['seats', 'Reservations'],
    ] as const) {
      const response = await fetch(server.url + path)
      expect(response.status).toBe(200)
      expect(await response.text()).toContain(title)
    }
    expect(await (await fetch(server.url + 'api/count')).json()).toBe(2)
  }
}, 30000)

test('the Bun browser build preserves optimistic updates during a pending action', async () => {
  await using app = await project()
  await app.copyExample()
  await app.write(
    'src/SeatPicker.tsx',
    `
    import { action, createOptimistic } from 'solid-js'
    export function SeatPicker(){
      const [saving,setSaving]=createOptimistic(false)
      const save=action(function*(){
        setSaving(true)
        yield new Promise(resolve=>{window.complete=resolve})
      })
      return <button disabled={saving()} onClick={()=>save()}>{saving()?'Saving':'Reserve'}</button>
    }`,
  )
  await using server = await serve(app.dir, 'build.ts')
  await using view = await open()
  await view.visit(server.url)
  const text = 'document.querySelector("button")?.textContent'
  await until(view, text, 'Reserve')
  await view.click('button')
  await until(view, text, 'Saving')
  expect(await view.read('document.querySelector("button").disabled')).toBe(true)
  await view.read('window.complete(),true')
  await until(view, text, 'Reserve')
  expect(await view.read('document.querySelector("button").disabled')).toBe(false)
  expect(view.errors).toEqual([])
})

test.each([4, ...graphSizes])(
  'all builders preserve reactive behavior across %i components',
  async (size) => {
    await using app = await project()
    await prepareGraph(app, size)
    for (const builder of builders) {
      await buildTarget(app, tools, builder, 'graph')
      const bundle = Bun.file(app.path(builder + '-client/client.js'))
      const original = await bundle.text()
      await buildTarget(app, tools, builder, 'trace')
      const script = app.path(builder + '-client/client.js')
      checkMappedScript(original, await Bun.file(script).text(), builder)
      const map = await sourceMap(Bun.file(script + '.map'))
      expect(map.sources.some((path) => path?.includes('@solidjs/signals/'))).toBe(true)
      using server = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        development: false,
        routes: {
          '/': () => new Response(Bun.file(app.path('index.html'))),
          '/client.js': () => new Response(original, { headers: { 'Content-Type': 'text/javascript' } }),
        },
      })
      await using view = await open()
      await view.visit(server.url.href)
      await until(view, 'document.querySelector("#lineup")?.children.length', size)
      await until(
        view,
        'document.querySelectorAll("#lineup main article h2").length',
        3 * Math.floor(size / 4),
      )
      expect(await view.read('typeof window.__SOLID_DIAGNOSTICS__')).toBe('undefined')
      const button = '#lineup > button'
      await view.click(button)
      await view.click(button)
      await until(view, 'document.querySelector("#lineup > button").disabled')
      if (size >= 4) {
        await view.click('#lineup > section > button')
        await until(view, 'document.querySelector("#lineup > section span")?.textContent', 'Closed')
      }
      expect(view.errors).toEqual([])
    }
  },
  20000,
)
