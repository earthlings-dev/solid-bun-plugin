/** Exercise actual loader chaining, graph selection, and failure recovery through Bun.build. */

import { expect, test } from 'bun:test'

import { solid } from '@earthlings/solid-bun-plugin'
import type { BunPlugin } from 'bun'

import { dependencies, exports as entrypoints, peerDependencies, peerDependenciesMeta } from '../package.json'
import { browserProduction } from '../src/production'
import { execute, project, required } from './project'

test('published entries and the example build without the comparison toolchain', async () => {
  const tools = /^(?:vite|rolldown|@solidjs\/vite-plugin|@rolldown\/[^/]+)(?:\/|$)/
  const declared = [dependencies, peerDependencies, peerDependenciesMeta].flatMap((group) =>
    Object.keys(group),
  )
  expect(declared.filter((name) => tools.test(name))).toEqual([])

  // Keep package imports visible in Bun's graph, including imports inside lazy compiler hooks.
  const result = await Bun.build({
    entrypoints: [...Object.values(entrypoints), './example/build.ts'],
    target: 'bun',
    packages: 'external',
    metafile: true,
    external: ['bun:bake/*'],
  })
  const inputs = required(result.metafile, 'published entry graph').inputs
  const packages = Object.values(inputs).flatMap((file) =>
    file.imports.map((item) => item.original ?? item.path),
  )
  expect(packages).toContain('@solidjs/compiler')
  expect(packages.filter((name) => tools.test(name))).toEqual([])
})

test('the optimized browser keeps initialization and removes unused exports and the server component branch', async () => {
  await using app = await project()
  await app.write(
    'src/model.ts',
    `
    const state=[]
    state.push("initialized")
    export function unused(){return "unreferenced-export"}
    export function read(){return __SOLID_SERVER_COMPONENTS__?"server-component-only":state.join(",")}
  `,
  )
  await app.write(
    'src/entry.ts',
    `import {read} from './model'
    export default read()`,
  )
  const build = await Bun.build({
    ...browserProduction,
    entrypoints: [app.path('src/entry.ts')],
    target: 'browser',
    plugins: [solid({ generate: 'dom', sourceRoots: [app.dir] })],
  })
  expect(await execute(build)).toBe('initialized')
  const script = await build.outputs[0]?.text()
  expect(script).not.toContain('server-component-only')
  expect(script).not.toContain('unreferenced-export')
})

test('component refresh is confined to development DOM hosts', async () => {
  expect(() => solid({ generate: 'dom', refresh: true })).toThrow('requires dev')
  expect(() => solid({ generate: 'ssr', dev: true, refresh: true })).toThrow('DOM')
  const build = (dev: boolean, refresh: boolean) =>
    Bun.build({
      entrypoints: ['./example/src/client.tsx'],
      target: 'browser',
      metafile: true,
      plugins: [solid({ generate: 'dom', sourceRoots: ['example/src'], dev, refresh })],
    })
  expect(() => build(true, true)).toThrow('HTML development')
  for (const dev of [true, false]) {
    const result = await build(dev, false)
    if (!result.metafile) throw new Error('Missing dependency graph.')
    const modules = Object.keys(result.metafile.inputs)
    expect(modules.some((path) => path.includes('solid-js/dist/refresh'))).toBe(false)
    expect(modules.some((path) => path.endsWith('SeatPicker.tsx'))).toBe(true)
  }
})

test('a skipped file reaches the next loader and an owned compiler error stops the chain', async () => {
  await using app = await project()
  await app.write(
    'src/main.ts',
    `import badge from '../other/Badge.jsx'
    import { renderToString } from '@solidjs/web'
    import { Picker } from './Picker'
    export default [badge, renderToString(Picker)]`,
  )
  await app.write('other/Badge.jsx', 'invalid JSX')
  const picker = 'src/Picker.tsx'
  await app.write(picker, 'export const Picker = () => <button on:click={() => 1}>Click</button>')
  const skipped: string[] = []
  const fallback: BunPlugin = {
    name: 'alternate-owner',
    setup(build) {
      build.onLoad({ filter: /\.[jt]sx$/ }, ({ path }) => {
        skipped.push(path)
        return { contents: 'export default 42', loader: 'js' }
      })
    },
  }
  const build = () =>
    Bun.build({
      entrypoints: [app.path('src/main.ts')],
      target: 'bun',
      throw: false,
      plugins: [solid({ generate: 'ssr', sourceRoots: [app.path('src')] }), fallback],
    })
  const failed = await build()
  expect(failed.success).toBe(false)
  const message = failed.logs.find((log) => log.level === 'error')?.message
  expect(message).toContain('Picker.tsx')
  expect(message).toContain('onClick')
  expect(message).not.toContain(process.cwd())
  expect(skipped).not.toContain(app.path(picker))
  await app.write(picker, 'export const Picker = () => <button>')
  expect((await build()).success).toBe(false)
  expect(skipped).not.toContain(app.path(picker))
  await app.write(
    picker,
    `import {label} from './missing'
    export const Picker = () => <button>{label}</button>`,
  )
  const unresolved = await build()
  expect(unresolved.success).toBe(false)
  expect(unresolved.logs[0]?.message).toContain('./missing')
  expect(unresolved.logs[0]?.position?.file).toEndWith('Picker.tsx')
  await app.write('src/missing.ts', 'export const label: string = "A < B & C"')
  expect(await execute(await build())).toEqual([42, '<button>A &lt; B &amp; C</button>'])
  expect(skipped).toContain(app.path('other/Badge.jsx'))
})

test('special JSX imports reach the loader that understands their representation', async () => {
  await using app = await project()
  await app.write('src/view.jsx', '<not-a-valid-component')
  await app.write(
    'src/main.ts',
    `import raw from './view.jsx?raw'
    export default raw`,
  )
  const result = await Bun.build({
    entrypoints: [app.path('src/main.ts')],
    target: 'bun',
    plugins: [
      solid({ generate: 'ssr', sourceRoots: [app.dir] }),
      {
        name: 'read-raw',
        setup(build) {
          build.onResolve({ filter: /\.jsx\?raw$/ }, () => ({
            path: app.path('src/view.jsx'),
            suffix: '?raw',
          }))
          build.onLoad({ filter: /\.jsx$/ }, ({ suffix }) => ({
            contents: JSON.stringify(suffix),
            loader: 'json',
          }))
        },
      },
    ],
  })
  expect(await execute(result)).toBe('?raw')
})

test('Bun erases a type-only dependency and follows a JSX component import', async () => {
  await using app = await project()
  await app.write(
    'src/main.tsx',
    `import {renderToString} from '@solidjs/web'
    import {Badge} from './badge.jsx'
    import type {Label} from './types'
    const label: Label = 'Seats'
    export default renderToString(() => <Badge label={label} />)`,
  )
  await app.write('src/badge.jsx', 'export function Badge(props) { return <strong>{props.label}</strong> }')
  const result = await Bun.build({
    entrypoints: [app.path('src/main.tsx')],
    target: 'bun',
    plugins: [solid({ generate: 'ssr', sourceRoots: [app.dir] })],
  })
  expect(await execute(result)).toBe('<strong>Seats</strong>')
})

test('an explicit text import returns the original file even under a selected root', async () => {
  await using app = await project()
  const raw = '<raw>Unclosed element'
  await app.write('src/label.jsx', raw)
  await app.write(
    'src/main.ts',
    `import text from './label.jsx' with { type: 'text' }
    export default text`,
  )
  const result = await Bun.build({
    entrypoints: [app.path('src/main.ts')],
    target: 'bun',
    plugins: [solid({ generate: 'ssr', sourceRoots: [app.dir] })],
  })
  expect(await execute(result)).toBe(raw)
})

test('concurrent router builds select both runtime branches and transitive JSX independently', async () => {
  const graph = async (server: boolean, source: boolean) => {
    // Bun can remove an entry that only re-exports bindings from the final input list.
    const loaded: string[] = []
    const observer: BunPlugin = {
      name: 'observe-routing',
      setup(build) {
        build.onLoad({ filter: /\.[jt]sx?$/ }, ({ path }) => {
          loaded.push(path.replaceAll('\\', '/'))
        })
      },
    }
    const result = await Bun.build({
      entrypoints: [server ? './example/src/routes.tsx' : './example/src/router.tsx'],
      target: server ? 'bun' : 'browser',
      conditions: [server ? 'node' : 'browser', ...(source ? ['solid'] : [])],
      plugins: [
        observer,
        solid({
          generate: server ? 'ssr' : 'dom',
          sourceRoots: ['./example/src'],
          hydratable: true,
          packages: ['@solidjs/router'],
        }),
      ],
      metafile: true,
      throw: false,
    })
    if (!result.success) throw new AggregateError(result.logs, 'Router compilation failed.')
    const paths = Object.keys(result.metafile?.inputs ?? {}).map((path) =>
      path.replaceAll('\\', '/').split('node_modules/').at(-1),
    )
    expect(paths).toContain(server ? '@solidjs/web/dist/server.js' : '@solidjs/web/dist/web.js')
    expect(paths).toContain(server ? 'solid-js/dist/server.js' : 'solid-js/dist/solid.js')
    expect(paths).not.toContain('@solidjs/compiler/index.js')
    if (source) {
      expect(loaded.some((file) => file.endsWith('/@solidjs/router/dist/index.jsx'))).toBe(true)
      for (const file of ['routers/index.js', 'routers/factory.jsx', 'routers/components.jsx']) {
        expect(paths).toContain('@solidjs/router/dist/' + file)
      }
    } else {
      expect(paths).toContain('@solidjs/router/dist/index.js')
      expect(paths).not.toContain('@solidjs/router/dist/routers/factory.jsx')
    }
  }
  await Promise.all([graph(true, true), graph(false, true)])
  await graph(false, false)
  await graph(true, true)
})
