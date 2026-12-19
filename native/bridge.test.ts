/** Run both compilers against the same files and consume the actual server entry. */
import { expect, test } from 'bun:test'

import { solid, type SolidOptions } from '@earthlings/solid-bun-plugin'
import { buildApplication, loadApplication } from '@earthlings/solid-bun-plugin/application'
import { solidNative } from '@earthlings/solid-bun-plugin/native'
import { buildServerFunctions } from '@earthlings/solid-bun-plugin/server-functions'
import { decodeResponse } from '@solidjs/web/server-functions/server'

import { moduleId } from '../src/assets'
import { buildPair } from '../src/pair'
import { execute, office, project, required } from '../tests/project'
import { writeSchedule } from '../tests/schedule'

test('the coordinator rejects a shared component edited after the native browser pass', async () => {
  await using app = await project()
  const client = app.path('src/View.tsx')
  await app.write('src/View.tsx', 'export const View=()=> <button>Reserve</button>')
  const pair = buildPair(
    { client, sourceRoots: [app.dir], nativeAddon: './solid.node' },
    {
      plugins: [],
      async entry() {
        await app.write('src/View.tsx', 'export const View=()=> <button>Changed</button>')
        return 'export {View} from ' + JSON.stringify('./' + moduleId(client))
      },
    },
  )
  await expect(pair).rejects.toThrow('Shared input changed')
})

test('the parser hook builds both renderers alongside router JSX and server references', async () => {
  await using app = await project()
  await app.copyExample()
  const options = office(app)
  const ordinary = await buildApplication(options)
  const native = await buildApplication({ ...options, nativeAddon: './solid.node' })
  expect(native.manifest).toEqual(ordinary.manifest)
  expect(native.assets.scripts).toEqual(ordinary.assets.scripts)
  const host = await loadApplication(native)
  const response = await host.fetch(new Request('http://localhost/seats'))
  expect(await response.text()).toContain('Reservations')
  const action = required(
    native.manifest.find((fn) => fn.name === 'readSeats'),
    'read reference',
  )
  const result = await host.fetch(
    new Request('http://localhost/_server/data/' + encodeURIComponent(action.id), {
      headers: { origin: 'http://localhost', 'X-Server-Function-Format': '8' },
    }),
  )
  expect(result.status).toBe(200)
  expect(await decodeResponse(result)).toBe(2)
  await result.bytes()
  await expect(buildApplication({ ...options, nativeAddon: './missing.node' })).rejects.toThrow(
    'missing.node',
  )
  const mapped = await buildApplication({ ...options, nativeAddon: './missing.node', sourcemap: 'linked' })
  expect(mapped.manifest).toEqual(ordinary.manifest)
  expect(mapped.client.outputs.some((file) => file.kind === 'sourcemap')).toBe(true)
})

test('inline directives still use the coordinator and unselected JSX cannot expose a server operation', async () => {
  await using app = await project()
  await app.write(
    'src/main.tsx',
    `import {Label} from './Label'
    export async function read(){'use server';return 'secret-body'}
    export const Page=()=> <Label/>`,
  )
  await app.write('src/Label.jsx', 'export function Label(){return <h1>Seats</h1>}')
  const options = {
    client: app.path('src/main.tsx'),
    sourceRoots: [app.path('src')],
    nativeAddon: './solid.node',
  }
  const pair = await buildServerFunctions(options)
  const ordinary = await buildServerFunctions({ client: options.client, sourceRoots: options.sourceRoots })
  expect(pair.manifest).toEqual(ordinary.manifest)
  expect(pair.manifest.map((fn) => fn.name)).toEqual(['read'])
  const code = await required(pair.client.outputs[0], 'client output').text()
  expect(code).not.toContain('secret-body')
  expect(code).toContain('Seats')
  await app.write('private.jsx', `'use server';export async function read(){return 'private'}`)
  await app.write('src/Label.jsx', `export {read as Label} from '../private'`)
  await expect(buildServerFunctions(options)).rejects.toThrow('outside the selected')
})

test('the parser hook produces the same reactive component bundles as onLoad', async () => {
  await using app = await project()
  await app.copyExample()
  const native = (opts: SolidOptions) => solidNative(opts, './solid.node')
  for (const workload of ['single', 'repeated', 'schedule']) {
    const size = workload === 'single' ? 1 : 128
    await writeSchedule(app, size, workload === 'schedule')
    for (const generate of ['dom', 'ssr'] as const) {
      const options = { generate, sourceRoots: [app.path('src')], hydratable: true }
      const run = async (plugin: typeof solid, entry = 'all.ts') => {
        const start = Bun.nanoseconds()
        const result = await Bun.build({
          entrypoints: [app.path('src/' + entry)],
          target: generate === 'ssr' ? 'bun' : 'browser',
          plugins: [plugin(options)],
          throw: false,
        })
        if (!result.success)
          throw new AggregateError(result.logs, result.logs.map((log) => log.message).join('\n'))
        const ms = (Bun.nanoseconds() - start) / 1e6
        return {
          result,
          ms,
          code: await required(
            result.outputs.find((file) => file.kind === 'entry-point'),
            'compiled entry',
          ).text(),
        }
      }
      const baseline = await run(solid)
      const candidate = await run(native)
      expect(candidate.code === baseline.code).toBe(true)
      expect(candidate.code).toContain('Reserve')
      const js: number[] = [],
        rust: number[] = []
      for (let n = 0; n < 9; n++) {
        for (const factory of n % 2 ? [solid, native] : [native, solid]) {
          const { ms } = await run(factory)
          const timings = factory === solid ? js : rust
          timings.push(ms)
        }
      }
      const median = (times: number[]) =>
        required(times.toSorted((a, b) => a - b)[4], 'median measurement').toFixed(2)
      console.log({ generate, workload, size, onLoadMs: median(js), nativeMs: median(rust) })
      if (generate === 'ssr') {
        await app.write(
          'src/server.ts',
          `import {renderToString} from '@solidjs/web'
          import {Picker${size - 1} as Page} from './all'
          export default renderToString(Page)`,
        )
        const html = await execute((await run(native, 'server.ts')).result)
        expect(html).toContain('Reserve')
        if (workload === 'schedule') expect(html).toContain('Sunday')
      }
      await app.write('src/bad.tsx', `'use server'; export async function leak(){return 'private'}`)
      await expect(run(native, 'bad.tsx')).rejects.toThrow('buildServerFunctions')
    }
  }
}, 30000)

test('the native hook leaves text imports intact and rejects broken component syntax', async () => {
  await using app = await project()
  const plugin = solidNative({ generate: 'ssr', sourceRoots: [app.dir] }, './solid.node')
  const raw = '<broken>'
  await app.write('input.jsx', raw)
  await app.write(
    'entry.ts',
    `import value from './input.jsx' with {type:'text'}
    export default value`,
  )
  const run = (name: string) =>
    Bun.build({ entrypoints: [app.path(name)], target: 'bun', plugins: [plugin], throw: false })
  expect(await execute(await run('entry.ts'))).toBe(raw)
  const failure = await run('input.jsx')
  expect(failure.success).toBe(false)
  expect(failure.logs[0]?.message).toBeTruthy()
})
