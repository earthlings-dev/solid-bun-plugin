/** Exercise the optional frontends through real graphs with shared dependencies and extracted CSS. */
import { expect, test } from 'bun:test'

import { reactiveScript } from '@earthlings/solid-bun-plugin/reactivescript'
import { tsrx } from '@earthlings/solid-bun-plugin/tsrx'

import { SolidError } from '../src'
import { decode } from '../src/program'
import { execute, project } from './project'

test('TSRX preserves the source directory for a CSS asset in a nested component', async () => {
  await using app = await project()
  await app.write('nested/seat.svg', '<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>')
  await app.write(
    'nested/view.tsrx',
    `export function Seat() @{
    <>
      <style>.seat { background-image: url("./seat.svg") }</style>
      <span class="seat">Seats</span>
    </>
  }`,
  )
  const result = await Bun.build({
    entrypoints: [app.path('nested/view.tsrx')],
    target: 'browser',
    metafile: true,
    plugins: [tsrx({ generate: 'dom', sourceRoots: [app.dir] })],
  })
  // Bun can inline SVGs as data URLs. Check which input supplied the icon in either representation.
  const icons = Object.keys(result.metafile?.inputs ?? {}).filter((file) => file.endsWith('.svg'))
  expect(icons).toHaveLength(1)
  expect(icons[0]?.replaceAll('\\', '/')).toEndWith('/nested/seat.svg')
})

test('TSRX styles with identical basenames keep distinct assets and disappear after an edit', async () => {
  await using app = await project()
  const component = (color: string) => `export function Status() @{
    <>
      ${color ? `<style>.seat { color: ${color} }</style>` : ''}
      <span class="seat">Seat</span>
    </>
  }`
  await app.write('left/Label.tsrx', component('red'))
  await app.write('right/Label.tsrx', component('blue'))
  await app.write(
    'main.ts',
    `import {Status as left} from './left/Label.tsrx'
    import {Status as right} from './right/Label.tsrx'
    import {renderToString} from '@solidjs/web'
    export default [renderToString(left),renderToString(right)]`,
  )
  const plugin = tsrx({ generate: 'dom', sourceRoots: [app.dir] })
  const build = () => Bun.build({ entrypoints: [app.path('main.ts')], target: 'browser', plugins: [plugin] })
  const server = () =>
    Bun.build({
      entrypoints: [app.path('main.ts')],
      target: 'bun',
      plugins: [tsrx({ generate: 'ssr', sourceRoots: [app.dir] })],
    })
  const result = await server()
  const body = await execute(result)
  if (!Array.isArray(body)) throw new Error('Expected two rendered labels.')
  expect(body).toHaveLength(2)
  expect(body[0]).not.toBe(body[1])
  expect((await build()).outputs.map((file) => file.type)).toContain('text/css;charset=utf-8')
  await Promise.all(['left', 'right'].map((dir) => app.write(dir + '/Label.tsrx', component(''))))
  const bare = await build()
  expect(bare.outputs.some((file) => file.path.endsWith('.css'))).toBe(false)
  expect(await execute(await server())).toEqual([
    '<span class="seat">Seat</span>',
    '<span class="seat">Seat</span>',
  ])
})

test('two ReactiveScript entries retain the shared component and the program stylesheet', async () => {
  await using app = await project()
  const child = `export component Label() {
    <style>.label { font-weight: bold }</style>
    <span class="label">Seats</span>
  }`
  await app.write('label.rx', child)
  const names = ['A', 'B']
  const entries = names.map((name) => app.path(name + '.rx'))
  for (const name of names) {
    await app.write(
      name + '.rx',
      `import { Label } from "./label.rx"
      export default component App() {
        <div>${name}<Label /></div>
      }`,
    )
  }
  await app.write(
    'main.ts',
    `import A from './A.rx'
    import B from './B.rx'
    import { createApp } from '@reactivescript/runtime'
    const html = main => new Promise(resolve => {
      const app = createApp()
      let text = ''
      app.stream(main(app), {write(chunk) { text += chunk }, end() { resolve(text) }})
    })
    export default [await html(A),await html(B)]`,
  )
  const plugin = reactiveScript({ generate: 'ssr', entries })
  const build = () =>
    Bun.build({ entrypoints: [app.path('main.ts')], target: 'bun', plugins: [plugin], throw: false })
  const result = await build()
  const body = await execute(result)
  expect(body).toEqual([expect.stringContaining('>A<'), expect.stringContaining('>B<')])
  expect(body).toEqual([expect.stringContaining('Seats'), expect.stringContaining('Seats')])
  const client = await Bun.build({
    entrypoints: entries,
    plugins: [reactiveScript({ generate: 'dom', entries })],
  })
  for (const output of client.outputs) expect(await output.text()).not.toContain(app.dir)
  expect(client.outputs.filter((file) => file.path.endsWith('.css'))).toHaveLength(2)
  await app.write('label.rx', child.replace('Seats', 'Available'))
  expect(await execute(await build())).toEqual([
    expect.stringContaining('Available'),
    expect.stringContaining('Available'),
  ])
})

test('the ReactiveScript checker rejects writes to derived values and recovers at the same path', async () => {
  await using app = await project()
  const entry = 'Picker.rx'
  const invalid = `export default component Picker() {
    source reserved := 0
    left = 2 - reserved
    <button onClick={() => { left := left - 1 }}>{left}</button>
  }`
  await app.write(entry, invalid)
  const plugin = reactiveScript({ generate: 'dom', entries: [app.path(entry)] })
  const build = () => Bun.build({ entrypoints: [app.path(entry)], plugins: [plugin], throw: false })
  const failed = await build()
  expect(failed.success).toBe(false)
  expect(failed.logs[0]?.message).toContain('[solid:check]')
  expect(failed.logs[0]?.message).not.toContain(process.cwd())
  expect(failed.logs[0]?.position?.file).toEndWith(entry)
  expect(failed.logs[0]?.position?.line).toBe(4)
  await app.write(entry, invalid.replace('left := left - 1', 'reserved := reserved + 1'))
  expect((await build()).success).toBe(true)
})

test('incomplete program output cannot stand in for a checked application', () => {
  const cwd = process.cwd()
  const entry = cwd + '/main.rx'
  for (const value of [
    null,
    { error: 'missing entry' },
    { diagnostics: [{ msg: 'missing code and rule' }] },
    { entry, modules: {}, css: '' },
    { entry, modules: { [entry]: { code: '' } } },
    { entry, css: '', modules: { [entry]: {} } },
  ]) {
    expect(() => decode(value, entry, cwd, 0)).toThrow(SolidError)
  }
})

test('a ReactiveScript adapter requires application entries and skips unrelated programs', async () => {
  for (const entries of [[], ['src/index.ts'], ['']]) {
    expect(() => reactiveScript({ generate: 'dom', entries })).toThrow(SolidError)
  }
  await using app = await project()
  const plugin = reactiveScript({ generate: 'ssr', entries: [app.path('app.rx')] })
  await app.write('unrelated.rx', 'invalid program')
  const result = await Bun.build({
    entrypoints: [app.path('unrelated.rx')],
    target: 'bun',
    plugins: [
      plugin,
      {
        name: 'another-owner',
        setup(build) {
          build.onLoad({ filter: /\.rx$/ }, () => ({ contents: 'export default 27', loader: 'js' }))
        },
      },
    ],
  })
  expect(await execute(result)).toBe(27)
})
