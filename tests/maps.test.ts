/** Trace an executable expression through the final bundle. A filename alone can name generated JSX. */
import { expect, test } from 'bun:test'
import { SourceMap } from 'node:module'

import { solid } from '@earthlings/solid-bun-plugin'
import { buildBrowserScript } from '@earthlings/solid-bun-plugin/browser'
import { reactiveScript } from '@earthlings/solid-bun-plugin/reactivescript'
import { tsrx } from '@earthlings/solid-bun-plugin/tsrx'

import { checkMappedScript } from './performance/targets'
import { execute, project, sourceMap } from './project'

const marker = 'missingSeat'

test('Bun maps a minified browser expression back to authored JSX', async () => {
  await using app = await project()
  const expression = '  return <b>{props.missingSeat()}</b>'
  const source = `export function Ticket(props) {\n${expression}\n}`
  await app.write('src/Ticket.tsx', source)
  const options = { entrypoint: app.path('src/Ticket.tsx'), sourceRoots: [app.dir] }
  const plain = await buildBrowserScript(options)
  expect(plain.map).toBeUndefined()
  const { code, map } = await buildBrowserScript({ ...options, sourcemap: true })
  if (!map) throw new Error('Missing composed map.')
  checkMappedScript(plain.code, code, 'bun')
  const position = code.indexOf(marker)
  expect(position).toBeGreaterThan(0)
  const rows = code.slice(0, position).split('\n')
  const payload = await sourceMap(new Blob([map]))
  expect(payload.sourcesContent).toContain(source)
  expect(map).not.toContain(process.cwd())
  const entry = new SourceMap(payload).findEntry(rows.length - 1, rows.at(-1)?.length ?? 0)
  expect(entry).toMatchObject({ originalLine: 1, originalColumn: expression.indexOf(marker) })
})

test('the single script build rejects extra stylesheets before publishing any output', async () => {
  await using app = await project()
  await app.write(
    'src/entry.tsx',
    `import './theme.css'
    export const Label=()=> <b>Label</b>`,
  )
  await app.write('src/theme.css', 'b{color:red}')
  await expect(
    buildBrowserScript({ entrypoint: app.path('src/entry.tsx'), sourceRoots: [app.dir] }),
  ).rejects.toThrow('single browser script')
})

test('a selected empty module remains a valid input with source maps enabled', async () => {
  await using app = await project()
  await app.write('Empty.tsx', '')
  const result = await Bun.build({
    entrypoints: [app.path('Empty.tsx')],
    sourcemap: 'linked',
    inputSourcemaps: true,
    plugins: [solid({ generate: 'dom', sourceRoots: [app.dir] })],
  })
  expect(result.success).toBe(true)
})

test('a checked ReactiveScript program keeps authored lines for both the entry and its child', async () => {
  await using app = await project()
  const child = `export component Label() {
    source booked := 713619
    <span>{booked}</span>
  }`
  const source = `import { Label } from "./nested/label.rx"
export default component App() {
    source capacity := 801359
    <style>.box { color: blue }</style>
    <section class="box">{capacity}<Label/></section>
}`
  await app.write('nested/label.rx', child)
  await app.write('app.rx', source)
  const entries = [app.path('app.rx')]
  for (const generate of ['dom', 'ssr'] as const) {
    const result = await Bun.build({
      entrypoints: entries,
      target: generate === 'dom' ? 'browser' : 'bun',
      minify: true,
      sourcemap: 'linked',
      inputSourcemaps: true,
      plugins: [reactiveScript({ entries, generate })],
    })
    const entry = result.outputs.find((file) => file.kind === 'entry-point' && file.path.endsWith('.js'))
    if (!entry?.sourcemap) throw new Error('Missing ReactiveScript map.')
    const payload = await sourceMap(entry.sourcemap)
    expect(payload.sourcesContent).toContain(source)
    expect(payload.sourcesContent).toContain(child)
    expect(JSON.stringify(payload)).not.toContain(process.cwd())
    const map = new SourceMap(payload)
    const output = await entry.text()
    for (const [name, line] of [
      ['713619', 1],
      ['801359', 2],
    ] as const) {
      const offset = output.indexOf(name)
      expect(offset).toBeGreaterThan(0)
      const rows = output.slice(0, offset).split('\n')
      const point = map.findEntry(rows.length - 1, rows.at(-1)?.length ?? 0)
      expect(point).toMatchObject({ originalLine: line, originalColumn: 4 })
    }
  }
})

test('a thrown server render resolves through the minified bundle to the original JSX', async () => {
  await using app = await project()
  const source = `import {renderToString} from '@solidjs/web'
    function Ticket(props: {seat?: string}) {
      return (
        <section>
          <p>{props.seat!.toUpperCase()}</p>
        </section>
      )
    }
    export default renderToString(()=> <Ticket/>)`
  await app.write('src/Ticket.tsx', source)
  const result = await Bun.build({
    entrypoints: [app.path('src/Ticket.tsx')],
    target: 'bun',
    minify: true,
    sourcemap: 'external',
    inputSourcemaps: true,
    plugins: [solid({ generate: 'ssr', sourceRoots: [app.dir] })],
  })
  const error: unknown = await execute(result).catch((cause: unknown) => cause)
  if (!(error instanceof TypeError)) throw new Error('Expected the missing seat to fail at render time.')
  const frame = error.stack?.match(/blob:[^ \n)]+:(\d+):(\d+)/)
  if (!frame) throw new Error(error.stack)
  const payload = await sourceMap(result.outputs.find((file) => file.kind === 'sourcemap'))
  const mapped = new SourceMap(payload).findEntry(Number(frame[1]) - 1, Number(frame[2]) - 1)
  // JavaScriptCore reports the failed property access on seat, before it can call toUpperCase.
  expect(mapped).toMatchObject({ originalLine: 4, originalColumn: source.split('\n')[4]?.indexOf('seat!') })
})

test('disabling input maps keeps the generated source and emits no inline compiler map', async () => {
  await using app = await project()
  const source = 'export const Label=()=> <b>Seat</b>'
  await app.write('Label.jsx', source)
  const output = await Bun.build({
    entrypoints: [app.path('Label.jsx')],
    inputSourcemaps: false,
    sourcemap: 'linked',
    plugins: [solid({ generate: 'dom', sourceRoots: [app.dir] })],
  })
  const map = await sourceMap(output.outputs.find((file) => file.kind === 'sourcemap'))
  expect(map.sourcesContent).not.toContain(source)
  expect(map.sourcesContent.some((value) => value?.includes('sourceMappingURL=data:'))).toBe(false)
})

for (const extension of ['tsx', 'jsx', 'tsrx']) {
  for (const generate of ['dom', 'ssr'] as const) {
    test(`${extension} maps ${generate} expressions to authored columns before and after minification`, async () => {
      await using app = await project()
      const custom = extension === 'tsrx'
      const file = 'nested/Ticket.' + extension
      const expression = '    <b>{props.missingSeat()}</b>'
      const source = [
        'export function Ticket(props) ' + (custom ? '@{' : '{ return ('),
        '  <section>',
        '    <span>Selected</span>',
        expression,
        '  </section>',
        custom ? '}' : ')}',
      ].join('\n')
      await app.write(file, source)
      for (const minify of [false, true]) {
        const result = await Bun.build({
          entrypoints: [app.path(file)],
          target: generate === 'dom' ? 'browser' : 'bun',
          external: ['@solidjs/web'],
          sourcemap: 'linked',
          inputSourcemaps: true,
          minify,
          plugins: [(custom ? tsrx : solid)({ generate, sourceRoots: [app.dir] })],
        })
        const entry = result.outputs.find((output) => output.kind === 'entry-point')
        if (!entry?.sourcemap) throw new Error('Expected a linked source map.')
        const output = await entry.text()
        const index = output.indexOf(marker)
        expect(index).toBeGreaterThan(0)
        const rows = output.slice(0, index).split('\n')
        const payload = await sourceMap(entry.sourcemap)
        const map = new SourceMap(payload)
        const point = map.findEntry(rows.length - 1, rows.at(-1)?.length ?? 0)
        expect(payload.sourcesContent).toContain(source)
        expect(JSON.stringify(payload)).not.toContain(process.cwd())
        expect(point).toMatchObject({ originalLine: 3, originalColumn: expression.indexOf(marker) })
        if (!('originalSource' in point)) throw new Error('Missing source position.')
        expect(point.originalSource).toEndWith('Ticket.' + extension)
        expect(point.originalSource).not.toContain('nested/nested/')
        const helper = output.indexOf('@solidjs/web')
        if (helper < 0) throw new Error('Expected an external renderer import.')
        const before = output.slice(0, helper).split('\n')
        const injected = map.findEntry(before.length - 1, before.at(-1)?.length ?? 0)
        expect(injected).not.toMatchObject({ originalLine: 3 })
      }
    })
  }
}
