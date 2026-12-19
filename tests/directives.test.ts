import { expect, test } from 'bun:test'

import { solid } from '@earthlings/solid-bun-plugin'
import { buildServerFunctions } from '@earthlings/solid-bun-plugin/server-functions'

import { execute, project, sourceMap } from './project'

test('a selected server directive fails a standalone build while ordinary strings reach the next loader', async () => {
  await using app = await project()
  for (const ext of ['jsx', 'tsx', 'js', 'ts']) {
    const file = 'nested/order.' + ext
    const build = () =>
      Bun.build({
        entrypoints: [app.path(file)],
        throw: false,
        plugins: [solid({ generate: 'dom', sourceRoots: [app.dir] })],
      })
    await app.write(file, '// "use server"\nexport const label="use server"')
    expect((await build()).success).toBe(true)
    for (const source of [
      '"use server"\nexport async function book() {return 1}',
      'export async function book() { "use server"; return 2 }',
      '"use\\x20server"; export async function book(){return 3}',
    ]) {
      await app.write(file, source)
      const result = await build()
      expect(result.success).toBe(false)
      expect(result.logs[0]?.message).toContain('buildServerFunctions')
    }
  }
})

test('an unselected server module cannot fall through into a paired browser build', async () => {
  await using app = await project()
  await app.write('src/client.ts', "export {read} from '../private/actions'")
  await app.write('private/actions.ts', `'use server'; export async function read(){return 'private'}`)
  const client = app.path('src/client.ts')
  await expect(buildServerFunctions({ client, sourceRoots: [app.path('src')] })).rejects.toThrow(
    'outside the selected',
  )
  const pair = await buildServerFunctions({ client, sourceRoots: [app.dir] })
  expect(pair.manifest).toHaveLength(1)
})

test('the client receives proxies and maps without function bodies or private dependencies', async () => {
  await using app = await project()
  await app.write('store.ts', `export const value='private-store-value'`)
  await app.write(
    'left/actions.ts',
    `'use server'
    import {value} from '../store'
    export async function read(){return value}`,
  )
  await app.write(
    'right/actions.tsx',
    `import {value} from '../store'
    export async function read(){'use server'; return value+'-private-suffix'}
    export function Book(){return <button onClick={()=>read()}>Book</button>}`,
  )
  await app.write(
    'client.ts',
    `export {read as left} from './left/actions'
    export {read as right,Book} from './right/actions'`,
  )
  const entryPoint = app.path('client.ts')
  const build = (minify: boolean) =>
    buildServerFunctions({ client: entryPoint, minify, sourceRoots: [app.dir], sourcemap: 'linked' })
  const pair = await build(true)
  const plain = await build(false)
  expect(pair.manifest).toEqual(plain.manifest)
  expect(pair.manifest).toHaveLength(2)
  expect(new Set(pair.manifest.map((entry) => entry.id)).size).toBe(2)
  expect(JSON.stringify(pair.manifest)).not.toContain(process.cwd())
  for (const { client, server, manifest } of [pair, plain]) {
    expect(client.outputs.some((file) => file.kind === 'sourcemap')).toBe(true)
    for (const output of client.outputs) {
      const text = await output.text()
      // These are distribution checks on the actual bytes, including sourcesContent.
      expect(text).not.toContain('private-store-value')
      expect(text).not.toContain('private-suffix')
      expect(text).not.toContain(process.cwd())
      if (output.kind === 'sourcemap') {
        const map = await sourceMap(output)
        expect(map.sources.some((name) => name?.endsWith('store.ts'))).toBe(false)
      }
    }
    const dispatch = await execute(server)
    if (typeof dispatch !== 'function') throw new TypeError('Expected a callable server handler.')
    for (const { id, file } of manifest) {
      const reply: unknown = await Reflect.apply(dispatch, undefined, [
        new Request('http://localhost/_server/data/' + encodeURIComponent(id), {
          method: 'POST',
          headers: {
            origin: 'http://localhost',
            'content-type': 'application/json',
            'X-Server-Function-Format': '8',
          },
          body: '[]',
        }),
      ])
      if (!(reply instanceof Response)) throw new TypeError('Expected an HTTP response.')
      expect(reply.status).toBe(200)
      const body = await reply.text()
      expect(body).toContain('private-store-value')
      expect(body.includes('private-suffix')).toBe(file.endsWith('right/actions.tsx'))
    }
  }
})

test('the paired build rejects inaccessible closure state and server-only registrations', async () => {
  await using app = await project()
  const client = app.path('orders.ts')
  const build = () => buildServerFunctions({ client, sourceRoots: [app.dir] })
  await app.write(
    'orders.ts',
    `export function create(order:number) {
    return async function read(){'use server'; return order}
  }`,
  )
  await expect(build()).rejects.toThrow('cannot capture')
  await app.write(
    'orders.ts',
    `'use server'
    import {hidden} from './hidden'
    export async function read(){return hidden()}`,
  )
  await app.write('hidden.ts', `'use server'; export async function hidden(){return false}`)
  await expect(build()).rejects.toThrow('absent from the client graph')
})
