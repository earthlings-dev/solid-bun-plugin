/** File ownership is decided from real directories, package manifests, and Bun's request metadata. */
import { expect, test } from 'bun:test'
import { symlink } from 'node:fs/promises'
import { resolve } from 'node:path'

import { solid, SolidError } from '../src'
import { configure } from '../src/options'
import { select } from '../src/selection'
import { project } from './project'

const options = { generate: 'dom' } as const
const config = configure(options)
const request = (path: string) => ({ path: resolve(path), namespace: 'file' })

test('omitted lists select the application source directory only', async () => {
  expect(await select(request('src/Button.jsx'), config)).toEqual({
    path: resolve('src/Button.jsx'),
    filename: 'src/Button.jsx',
  })
  for (const path of [
    'src-old/Button.tsx',
    'src/x.ts',
    'src/legacy.js',
    'src/x.tsrx',
    'src/x.rx',
    'src/x.tsx?raw',
    'src/node_modules/pkg/x.tsx',
    'shared/Link.tsx',
  ]) {
    expect(await select(request(path), config)).toBeUndefined()
  }
})

test('a non-file namespace, query, fragment, or import attribute delegates to another loader', async () => {
  const file = request('src/Button.tsx')
  for (const metadata of [
    { namespace: 'virtual' },
    { suffix: '?raw' },
    { suffix: '#resource' },
    { with: { type: 'text' } },
  ]) {
    expect(await select({ ...file, ...metadata }, config)).toBeUndefined()
  }
  expect(await select({ ...file, with: {}, suffix: '' }, config)).toBeDefined()
})

test('links select the physical source root and cannot smuggle an external file into it', async () => {
  await using app = await project()
  await app.write('ui/Button.tsx', '')
  await app.write('other/Link.tsx', '')
  await symlink(app.path('ui'), app.path('src'), 'dir')
  await symlink(app.path('other/Link.tsx'), app.path('ui/Link.tsx'), 'file')
  const roots = [app.path('src')]
  const settings = configure({ ...options, sourceRoots: roots })
  roots[0] = app.path('other')
  const button = await select(request(app.path('src/Button.tsx')), settings)
  expect(button?.path).toBe(app.path('ui/Button.tsx'))
  expect(await select(request(app.path('ui/Button.tsx')), settings)).toEqual(button)
  expect(await select(request(app.path('src/Link.tsx')), settings)).toBeUndefined()
})

test('package membership uses the closest exact name even below an approved directory', async () => {
  await using app = await project()
  const root = 'src/node_modules/@sample/views'
  await app.write(root + '/package.json', '{"name":"@sample/views"}')
  await app.write(root + '/node_modules/other/package.json', '{"name":"other"}')
  await app.write('workspace/package.json', '{"name":"@sample/views-old"}')
  await app.write('workspace/View.jsx', '')
  await symlink(app.path('workspace'), app.path('src/node_modules/linked'), 'dir')
  const file = (name: string) => request(app.path(name))
  const packages = ['@sample/views']
  const sourceRoots = [app.path('src')]
  const selected = configure({ ...options, sourceRoots, packages })
  packages.push('other')
  expect((await select(file(root + '/dist/View.jsx'), selected))?.filename).toBe(
    '@sample/views/dist/View.jsx',
  )
  expect(await select(file(root + '/node_modules/other/View.jsx'), selected)).toBeUndefined()
  expect(await select(file(root + '/dist/View.jsx'), configure({ ...options, sourceRoots }))).toBeUndefined()
  const linked = file('src/node_modules/linked/View.jsx')
  expect(await select(linked, selected)).toBeUndefined()
  const workspace = configure({ ...options, sourceRoots: [], packages: ['@sample/views-old'] })
  expect((await select(linked, workspace))?.filename).toBe('@sample/views-old/View.jsx')
  expect(await select(file('src/View.jsx'), workspace)).toBeUndefined()
  expect(await select(linked, configure({ ...options, sourceRoots: [], packages: [] }))).toBeUndefined()
})

test('invalid JavaScript options fail before plugin registration', () => {
  const invalid = [
    undefined,
    null,
    [],
    {},
    { generate: 'universal' },
    { dev: 1 },
    { hydratable: null },
    { sourceRoots: [false] },
    { sourceRoots: [' '] },
    { packages: 'a' },
    { packages: ['@scope'] },
    { packages: ['a/path'] },
    { packages: ['@scope/name/entry'] },
    { generate: 'dom', cache: true },
  ]
  for (const value of invalid) {
    const input =
      value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length
        ? { ...options, ...value }
        : value
    // Exercise the same unchecked call a JavaScript consumer can make.
    expect(() => {
      Reflect.apply(solid, undefined, [input])
    }).toThrow(SolidError)
  }
})

test('a broken dependency manifest reports its own read error', async () => {
  await using app = await project()
  await app.write('node_modules/broken/package.json', '{')
  const settings = configure({ ...options, packages: ['broken'] })
  const file = request(app.path('node_modules/broken/App.tsx'))
  await expect(select(file, settings)).rejects.toMatchObject({ phase: 'read', file: 'broken/package.json' })
})

test('incompatible renderer and host combinations fail during Bun setup', async () => {
  for (const [generate, target] of [
    ['ssr', 'browser'],
    ['dom', 'bun'],
    ['ssr', 'node'],
  ] as const) {
    const run = async () =>
      Bun.build({ entrypoints: ['./example/src/client.tsx'], target, plugins: [solid({ generate })] })
    await expect(run()).rejects.toThrow(`generate "${generate}" requires target`)
  }
})
