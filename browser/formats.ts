/** Exercise both frontends through their emitted stylesheets and the live browser DOM. */
import { expect, test } from 'bun:test'

import { reactiveScript } from '@earthlings/solid-bun-plugin/reactivescript'
import { tsrx } from '@earthlings/solid-bun-plugin/tsrx'
import type { BunPlugin } from 'bun'

import { execute, project } from '../tests/project'
import { until, type View } from './view'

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
          `<!doctype html><link rel="stylesheet" href="/main.css"><main>${markup}</main><span class="seat">Outside</span><script>window.serverButton=document.querySelector('main button')</script><script type="module" src="/main.js"></script>`,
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

export function formats(open: () => Promise<View>) {
  reactivePrograms(open)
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
    await using view = await open()
    const weight = (selector: string) =>
      view.read(`getComputedStyle(document.querySelector(${JSON.stringify(selector)})).fontWeight`)
    await view.visit(server.url)
    expect(await view.read('document.querySelector("main .seat").textContent')).toBe('2 left')
    expect(await weight('main .seat')).toBe('700')
    expect(await view.read('document.querySelector("body > .seat").textContent')).toBe('Outside')
    expect(await weight('body > .seat')).toBe('400')
    await app.write('label.tsrx', label(900))
    await server.rebuild()
    await view.reload()
    expect(await weight('main .seat')).toBe('900')
    expect(await weight('body > .seat')).toBe('400')
    expect(view.errors).toEqual([])
  })
}

function reactivePrograms(open: () => Promise<View>) {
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
      await using view = await open()
      await view.visit(server.url, hydratable ? '**/main.js' : undefined)
      const button = 'document.querySelector("main button")'
      expect(await view.read('document.querySelectorAll("button").length')).toBe(1)
      expect(await view.read(`window.serverButton===${button}`)).toBe(hydratable)
      expect(await view.read(`getComputedStyle(${button}).color`)).toBe('rgb(31, 44, 99)')
      for (const count of [1, 0]) {
        await view.click('main button')
        await until(view, button + '.textContent', `Reserve · ${count} left`)
        expect(await view.read(button + '.disabled')).toBe(count === 0)
      }
      expect(view.errors).toEqual([])
    },
  )
}
