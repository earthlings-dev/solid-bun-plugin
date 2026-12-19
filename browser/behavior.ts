/** Shared browser contracts use public UI and HTTP effects observable from either engine. */
import { expect, test } from 'bun:test'
import { copyFile, mkdtemp, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { launch, project, serve } from '../tests/project'
import { formats } from './formats'
import { until, type View } from './view'

/** Check query snapshots and live updates independently in each session. */
export async function office(open: () => Promise<View>, url: string) {
  await using first = await open()
  await using second = await open()
  await first.visit(url + 'seats')
  await second.visit(url)
  await until(first, `document.querySelector('#live')?.textContent`, '2 left')
  await until(second, `document.querySelector('h1')?.textContent`, 'Box office')
  await second.read(`window.nav=document.querySelector('nav'),true`)
  await second.click('a[href="/seats"]')
  await until(second, `document.querySelector('#live')?.textContent`, '2 left')
  const active = `document.querySelector('nav [aria-current="page"]')?.textContent`
  const checked = `document.querySelector('#query')?.textContent`
  expect(await second.read('window.nav===document.querySelector("nav")')).toBe(true)
  for (const view of [first, second]) {
    await until(view, active, 'Seats')
    await until(view, checked, 'Last checked · 2')
    await until(view, `getComputedStyle(document.querySelector('#live')).fontWeight`, '700')
  }
  await first.click('button')
  await until(first, `document.querySelector('#submissions')?.textContent`, '1 submitted')
  await until(first, checked, 'Last checked · 1')
  await until(second, `document.querySelector('#live')?.textContent`, '1 left')
  expect(await second.read(checked)).toBe('Last checked · 2')
  await second.click('button')
  await until(second, checked, 'Last checked · 0')
  expect(await first.read(checked)).toBe('Last checked · 1')
  for (const view of [first, second]) {
    await until(view, `document.querySelector('#live')?.textContent`, '0 left')
    expect(await view.read(`document.querySelector('button').disabled`)).toBe(true)
    expect(view.errors).toEqual([])
  }
  expect(await (await fetch(url + 'api/count')).json()).toBe(0)
  expect(await (await fetch(url + 'seats')).text()).toContain('<!--$-->0<!--/--> left')
  await second.back()
  await until(second, `document.querySelector('h1')?.textContent`, 'Box office')
  await until(second, active, 'Home')
  expect(await second.read('window.nav===document.querySelector("nav")')).toBe(true)
}

/** The same HTTP host must work across direct page requests and subsequent browser navigation. */
export function scenarios(open: () => Promise<View>) {
  formats(open)
  hydration(open)
  streaming(open)
  development(open)
  deployments(open)
  applicationHosts(open)
}

function hydration(open: () => Promise<View>) {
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
    await using view = await open()
    await view.visit(server.url)
    await until(view, 'document.body.dataset.claiming', 'true')
    await view.read('window.old=document.querySelector("main button"),true')
    const file = 'src/SeatPicker.tsx'
    const source = await Bun.file(app.path(file)).text()
    await app.write(file, source.replace('Reserve', 'Select') + '\ndocument.body.dataset.evaluated="yes"')
    await until(view, 'document.body.dataset.evaluated', 'yes')
    expect(await view.read('window.old.isConnected')).toBe(true)
    expect(await view.read('window.old.textContent')).toBe('Reserve · 2 left')
    await view.read('document.dispatchEvent(new Event("release"))')
    await until(view, 'document.querySelector("button")?.textContent', 'Select · 2 left')
    await view.click('button')
    await until(view, 'document.querySelector("button")?.textContent', 'Select · 1 left')
    expect(await view.read('document.querySelectorAll("main button").length')).toBe(1)
    expect(view.errors).toEqual([])
  })

  test('mounting and hydration update the original button until the owner disposes it', async () => {
    await using app = await project()
    await app.copyExample()
    const path = 'src/hydrate.tsx'
    await app.write(
      path,
      `window.serverButton=document.querySelector('button')
      ${await Bun.file(app.path(path)).text()}`,
    )
    for (const [entry, script] of [
      ['ssr.ts', 'hydrate'],
      ['build.ts', 'client'],
    ] as const) {
      await using server = await serve(app.dir, entry)
      await using view = await open()
      await view.visit(server.url)
      if (script === 'client') await view.read('window.serverButton=document.querySelector("button"),true')
      await until(view, 'window.serverButton?.textContent', 'Reserve · 2 left')
      for (const count of [1, 0]) {
        await view.click('button')
        await until(view, 'window.serverButton.textContent', `Reserve · ${count} left`)
        expect(await view.read('window.serverButton===document.querySelector("button")')).toBe(true)
        expect(await view.read('window.serverButton.disabled')).toBe(count === 0)
      }
      await view.read('window.serverButton.click()')
      expect(await view.read('window.serverButton.textContent')).toBe('Reserve · 0 left')
      await view.read(`import('/${script}.js').then(module=>module.dispose())`)
      await until(view, '!window.serverButton.isConnected && !document.querySelector("button")')
      expect(view.errors).toEqual([])
    }
  })
}

function streaming(open: () => Promise<View>) {
  test('the standalone dispatcher shares inventory across sessions and reports exhaustion', async () => {
    await using app = await project()
    await app.copyExample()
    await using server = await serve(app.dir, 'functions.ts')
    await using first = await open()
    await using other = await open()
    await first.visit(server.url)
    await other.visit(server.url)
    const status = 'document.querySelector("output").textContent'
    await first.click('button')
    await until(first, status, '1 left')
    await other.click('button')
    await until(other, status, '0 left')
    await first.click('button')
    await until(first, status, 'Reservation failed')
    expect([...first.errors, ...other.errors]).toEqual([])
  })
  test('a browser releases delayed server content from the shell and hydrates it in place', async () => {
    await using app = await project()
    await app.copyExample()
    // Only a script in the first chunk can release the server render.
    await app.write(
      'src/Schedule.tsx',
      `import {createMemo,Loading} from 'solid-js'
    import {isServer} from '@solidjs/web'
    import {SeatPicker} from './SeatPicker'
    export const pending=Promise.withResolvers()
    export function Schedule(){
      const event=createMemo(async()=>{
        if(isServer)await pending.promise
        return 'Concert'
      })
      return <><h1>Schedule</h1><Loading fallback={<span id="waiting">Waiting</span>}>
        <section><strong>{event()}</strong><SeatPicker/></section>
      </Loading></>
    }`,
    )
    await app.write(
      'src/full-server.tsx',
      `import {ssr} from '@solidjs/web'
    import {Schedule,pending} from './Schedule'
    export default {
      api(){pending.resolve();return new Response(null)},
      render:()=>[<Schedule/>,ssr('<script>window.shell=document.querySelector("h1");window.early=!!document.querySelector("#waiting");fetch("/api/release")</script>')]
    }`,
    )
    await app.write(
      'src/full-client.tsx',
      `import {hydrate} from '@solidjs/web'
    import {Schedule} from './Schedule'
    window.picker=document.querySelector('button')
    hydrate(()=><Schedule/>,document.getElementById('root'))`,
    )
    await using server = await serve(app.dir, 'full.ts')
    await using view = await open()
    await view.visit(server.url)
    expect(await view.read('window.early')).toBe(true)
    await until(view, 'document.querySelector("strong")?.textContent', 'Concert')
    await view.click('button')
    await until(view, 'document.querySelector("button")?.textContent', 'Reserve · 1 left')
    expect(await view.read('window.shell===document.querySelector("h1")')).toBe(true)
    expect(await view.read('window.picker===document.querySelector("button")')).toBe(true)
    expect(await view.read('document.querySelector("#waiting")===null')).toBe(true)
    expect(view.errors).toEqual([])
  })
}

function development(open: () => Promise<View>) {
  test('a running application tracks added, edited, renamed, and removed pages', async () => {
    await using app = await project()
    await app.copyExample()
    // The links stay fixed. Only page discovery can make either destination routable.
    await app.write(
      'src/pages/index.tsx',
      `export default function Home(){
      return <><h1>Box office</h1><a href="/extra">Offers</a><a href="/extra-new">New offers</a></>
    }`,
    )
    await using server = await serve(app.dir, 'dev-full.ts')
    await using view = await open()
    try {
      await view.visit(server.url)
      const loaded = `document.querySelector("h1")?.textContent`
      await until(view, loaded, 'Box office')
      async function next(operation: () => Promise<unknown>) {
        await view.read('window.beforeEdit=true')
        await view.navigation(operation)
        await until(view, '!window.beforeEdit && !!document.querySelector("nav")')
      }
      async function checkPage(slug: string, title: string) {
        const response = await fetch(server.url + slug)
        expect(response.status).toBe(200)
        expect(await response.text()).toContain(title)
        await view.read('window.homeLayout=document.querySelector("nav"),true')
        await view.click(`a[href="/${slug}"]`)
        await until(view, loaded, title)
        expect(await view.read('window.homeLayout===document.querySelector("nav")')).toBe(true)
      }
      const path = 'src/pages/extra.tsx'
      const renamed = 'src/pages/extra-new.tsx'
      const component = `export default function Extra(){return <h1>Special</h1>}`
      await next(() => app.write(path, component))
      await checkPage('extra', 'Special')
      await app.write(path, 'export default function Extra(){ return <h1> }')
      const deadline = performance.now() + 3000
      while (!server.logs().includes('Solid rebuild failed') && performance.now() < deadline)
        await Bun.sleep(20)
      expect(server.logs()).toContain('Solid rebuild failed')
      expect(await (await fetch(server.url + 'extra')).text()).toContain('Special')
      expect(await view.read('window.homeLayout===document.querySelector("nav")')).toBe(true)
      await next(() => app.write(path, component.replace('Special', 'Updated')))
      await until(view, loaded, 'Updated')
      await view.visit(server.url)
      await next(() => rename(app.path(path), app.path(renamed)))
      expect((await fetch(server.url + 'extra')).status).toBe(404)
      await checkPage('extra-new', 'Updated')
      await view.visit(server.url)
      await next(() => rm(app.path(renamed)))
      expect((await fetch(server.url + 'extra-new')).status).toBe(404)
      await view.click('a[href="/seats"]')
      await until(view, `document.querySelector('#live')?.textContent`, '2 left')
      expect(view.errors).toEqual([])
    } catch (error) {
      throw new Error(server.logs(), { cause: error })
    }
  }, 20000)
  test('repeated component updates retain the document and the sibling signal', async () => {
    await using app = await project()
    await app.copyExample()
    await using server = await serve(app.dir, 'dev.ts', '--refresh')
    await using view = await open()
    await view.visit(server.url)
    await view.fill('input', 'Alex')
    await until(view, 'document.querySelector("output")?.textContent', 'Alex')
    await view.read('window.original=document.querySelector("input"),true')
    const path = 'src/SeatPicker.tsx'
    const source = await Bun.file(app.path(path)).text()
    for (let i = 0; i < 10; i++) {
      await app.write(path, source.replace('Reserve', `Book ${i}`))
      const label = 'document.querySelector("button")?.textContent'
      await until(view, label, `Book ${i} · 2 left`)
      await view.click('button')
      await until(view, label, `Book ${i} · 1 left`)
      expect(await view.read('window.original===document.querySelector("input")')).toBe(true)
      expect(await view.read('document.querySelector("output").textContent')).toBe('Alex')
    }
    expect(view.errors).toEqual([])
  }, 20000)
}

function deployments(open: () => Promise<View>) {
  for (const mode of ['jit', 'aot']) {
    test(`the ${mode} executable serves the application without its checkout`, async () => {
      await using app = await project()
      await app.copyExample()
      const compile = Bun.spawn([process.execPath, 'deploy.ts', ...(mode === 'aot' ? ['--aot'] : [])], {
        cwd: app.dir,
        stderr: 'pipe',
        stdout: 'pipe',
      })
      const [exit, log, errors] = await Promise.all([
        compile.exited,
        Bun.readableStreamToText(compile.stdout),
        Bun.readableStreamToText(compile.stderr),
      ])
      if (exit) throw new Error(errors)
      const dir = await mkdtemp(join(tmpdir(), 'solid-office-'))
      try {
        const path = join(dir, 'office')
        await copyFile(app.path('dist/office' + (mode === 'aot' ? '-aot' : '')), path)
        await using server = await launch(dir, [path], true)
        const start = performance.now()
        for (let i = 0; i < 20; i++) {
          const response = await fetch(server.url + 'seats')
          expect(await response.text()).toContain('Reservations')
        }
        console.log({
          mode,
          build: log.trim(),
          startupMs: server.startup,
          twentyPagesMs: performance.now() - start,
        })
        await office(open, server.url)
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    }, 30000)
  }
}

function applicationHosts(open: () => Promise<View>) {
  test('Bake hydrates the server page and delivers an edited component', async () => {
    await using app = await project()
    await app.copyExample()
    await using server = await serve(app.path('bake'), 'bake', '--port=0', '--host=127.0.0.1')
    const html = await (await fetch(server.url)).text()
    expect(html).toContain('Reserve ·')
    expect(html).toContain('_hk=')
    await using view = await open()
    await view.visit(server.url)
    await view.click('button')
    await until(view, `document.querySelector('button')?.textContent`, 'Reserve · 1 left')
    const file = 'src/SeatPicker.tsx'
    await view.navigation(async () =>
      app.write(file, (await Bun.file(app.path(file)).text()).replace('Reserve', 'Book')),
    )
    await until(view, `document.querySelector('button')?.textContent`, 'Book · 2 left')
    await view.click('button')
    await until(view, `document.querySelector('button')?.textContent`, 'Book · 1 left')
    await view.visit(server.url + 'events/42')
    await until(view, `document.querySelector('article h2')?.textContent`, 'Event 42')
    expect(view.errors).toEqual([])
  })
  test('hydrated reservations revalidate queries and reach another browser session', async () => {
    await using app = await project()
    await app.copyExample()
    const entry = 'src/full-client.tsx'
    await app.write(
      entry,
      `window.beforeHydrate=document.querySelector('nav')
      ${await Bun.file(app.path(entry)).text()}`,
    )
    await using server = await serve(app.dir, 'full.ts')
    try {
      await office(open, server.url)
      await using direct = await open()
      await direct.visit(server.url + 'seats')
      await until(direct, `window.beforeHydrate===document.querySelector('nav')`)
      expect(await direct.read('document.querySelectorAll("button").length')).toBe(1)
    } catch (error) {
      throw new Error(server.logs(), { cause: error })
    }
  })
}
