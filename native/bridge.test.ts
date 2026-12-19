/** Run both compilers against the same files and consume the actual server entry. */
import { expect, test } from 'bun:test'

import { solid, type SolidOptions } from '@earthlings/solid-bun-plugin'
import { solidNative } from '@earthlings/solid-bun-plugin/native'

import { execute, project, required } from '../tests/project'

/** Vary the cost of JSX lowering and the number of imports while keeping the same component count. */
function schedule(index: number, picker: string) {
  switch (index % 4) {
    case 0:
      return picker
    case 1:
      return `import {SeatPicker as Button} from './picker${index - 1}'
    export function SeatPicker(props:{title?:string}){
      return <article data-room={${index}}><header>{props.title ?? "Main stage"}</header><Button/></article>
    }`
    case 2:
      return `import {createSignal,Show} from 'solid-js'
    import {SeatPicker as Event} from './picker${index - 1}'
    export function SeatPicker(){
      const [open,toggle]=createSignal(true)
      return <section><button aria-expanded={open()} onClick={()=>toggle(v=>!v)}>Room ${index}</button>
        <Show when={open()} fallback={<span>Closed</span>}><Event title="Matinee"/></Show>
      </section>
    }`
    default:
      return `import {For} from 'solid-js'
    import {SeatPicker as Room} from './picker${index - 1}'
    export function SeatPicker(){
      return <main><h1>Schedule ${index}</h1>
        <For each={["Friday","Saturday","Sunday"]}>{day=><article><h2>{day}</h2><Room/></article>}</For>
      </main>
    }`
  }
}

test('the parser hook produces the same reactive component bundles as onLoad', async () => {
  await using app = await project()
  await app.copyExample()
  const native = (opts: SolidOptions) => solidNative(opts, './solid.node')
  const source = await Bun.file(app.path('src/SeatPicker.tsx')).text()
  for (const workload of ['single', 'repeated', 'schedule']) {
    const size = workload === 'single' ? 1 : 128
    const imports: string[] = []
    for (let i = 0; i < size; i++) {
      await app.write(`src/picker${i}.tsx`, workload === 'schedule' ? schedule(i, source) : source)
      imports.push(`export {SeatPicker as Picker${i}} from './picker${i}'`)
    }
    await app.write('src/all.ts', imports.join('\n'))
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
