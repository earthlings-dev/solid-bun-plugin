import { expect, test } from 'bun:test'

import { encode } from '@jridgewell/sourcemap-codec'

import { devDependencies } from '../package.json'
import { attribute } from './performance/attribution'
import { webMemory, webProcesses } from './performance/browser'
import { difference, overBudget } from './performance/bundles'
import { installedVersions, installGraph } from './performance/installs'
import { compare, Measurements, summarize } from './performance/measure'
import { builders, checkMappedScript, graphSizes } from './performance/targets'
import { project, required } from './project'

test('source spans charge UTF-8 bytes once and preserve export aliases and unmapped glue', () => {
  const map = {
    version: 3,
    file: 'client.js',
    sourceRoot: '',
    names: [],
    sources: ['../node_modules/@solidjs/signals/dist/prod/core.js', '../../app.tsx'],
    sourcesContent: [
      'function f(){return 3}\nexport {f as read, f as get}\nexport const unused=true',
      'const value=read()',
    ],
    mappings: encode([[[0, 0, 0, 0], [2], [3, 1, 0, 0]]]),
  }
  const output = attribute('éè;x\n', map)
  expect(output.unmapped).toBe(2)
  expect(output.modules).toEqual([
    {
      id: '@solidjs/signals/dist/prod/core.js',
      bytes: 4,
      retained: [{ names: ['read', 'get'], bytes: 4 }],
      withoutSpan: ['unused'],
    },
    { id: '<application>', bytes: 1, retained: [], withoutSpan: [] },
  ])
  expect(() => attribute('x', { ...map, mappings: encode([[[0, 4, 0, 0]]]) })).toThrow('mapped module')
  expect(() => attribute('x', { ...map, mappings: '' })).toThrow('signals runtime')
})

test('a compressed transfer fails its budget independently of other graphs and content codings', () => {
  const series = new Measurements(1, 300)
  for (const size of graphSizes)
    for (const builder of builders) {
      series.record(`graph.${size}.${builder}.gzip`, 'bytes', 100)
      series.record(`graph.${size}.${builder}.br`, 'bytes', 80)
    }
  const metrics = series.report('compare-build').metrics
  expect(overBudget(metrics)).toEqual([])
  metrics['graph.1.bun.br'] = summarize('bytes', [81])
  expect(overBudget(metrics)).toEqual(['graph.1.bun.br'])
  metrics['graph.32.bun.gzip'] = summarize('bytes', [101])
  expect(overBudget(metrics)).toEqual(['graph.1.bun.br', 'graph.32.bun.gzip'])
  expect(() => overBudget({})).toThrow('graph.1.bun.gzip')
  expect(() => overBudget({ 'graph.1.bun.gzip': summarize('bytes', [100]) })).toThrow('vite')
})

test('export deltas account for aliases, other statements, and code present in just one build', () => {
  const mod = {
    id: 'solid-js/dist/solid.js',
    bytes: 10,
    retained: [{ names: ['read', 'get'], bytes: 8 }],
    withoutSpan: [],
  }
  const left = { modules: [mod], identity: 11, unmapped: 1, gzip: 6, br: 5 }
  const right = {
    modules: [
      {
        ...mod,
        bytes: 7,
        retained: [
          { names: ['read', 'get'], bytes: 3 },
          { names: ['lost'], bytes: 1 },
        ],
      },
    ],
    identity: 9,
    unmapped: 2,
    gzip: 7,
    br: 6,
  }
  const delta = difference(left, right)
  expect(delta.byModule[mod.id]).toBe(3)
  expect(delta.byExport).toEqual({
    [mod.id + '#read|get']: 5,
    [mod.id + '#lost']: -1,
    [mod.id + '#<other>']: -1,
  })
  expect(delta.identity).toBe(2)
  expect(delta.br).toBe(-1)
  expect(() => difference({ ...left, modules: [{ ...mod, bytes: 1 }] }, right)).toThrow('Overlapping')
})

function paired(node: string, fixture: string, throughput: number) {
  const metrics = new Measurements(2, 300)
  metrics.tools['node'] = node
  metrics.fixtures['application'] = fixture
  metrics.record('bun', 'ops/s', throughput, throughput * 2)
  metrics.record('node', 'ops/s', 100, 200)
  metrics.pair('bun', 'node')
  return metrics.report('compare-http')
}

test('relative costs retain each paired sample and reject a changed fixture or missing tool identity', () => {
  const before = paired('26', 'abc', 200)
  const after = paired('27', 'abc', 100)
  expect(before.metrics['bun.relativeTo.node']?.samples).toEqual([0.5, 0.5])
  const changes = compare(after, before, 10)
  expect(changes.regressions).toEqual(['bun', 'bun.relativeTo.node'])
  expect(changes.previousVersions?.['node']).toBe('26')
  expect(() => compare(after, paired('26', 'def', 200), 10)).toThrow('differ')
  expect(() => compare(after, { ...before, versions: {} }, 10)).toThrow('version')
  const broken = new Measurements(1, 300)
  broken.record('left', 'ms', 1)
  broken.record('right', 'bytes', 1)
  broken.pair('left', 'right')
  expect(() => broken.report('compare')).toThrow('paired series')
})

test('the WebKit memory sample excludes existing renderers and rejects ambiguous process identities', () => {
  const line = '42 1255 /System/Library/com.apple.WebKit.WebContent'
  const before = webProcesses(line)
  expect(
    webMemory(before, webProcesses(line + '\n  51  200 com.apple.WebKit.WebContent\n44 153 Chromium')),
  ).toBe(204800)
  expect(() => webMemory(before, before)).toThrow('Found 0')
  expect(() => webMemory(new Map(), webProcesses(line + '\n45 1 com.apple.WebKit.WebContent'))).toThrow(
    'Found 2',
  )
})

test('the installation graphs include a Solid application and linked workspace packages', () => {
  const app = installGraph('application')
  expect(app.size).toBe(1)
  const repo = installGraph('monorepo')
  expect(repo.size).toBe(25)
  const parse = (files: Map<string, string>, file: string): unknown =>
    JSON.parse(required(files.get(file), 'package'))
  expect(parse(app, 'package.json')).toMatchObject({
    dependencies: { 'solid-js': devDependencies['solid-js'], vite: devDependencies.vite },
  })
  expect(parse(repo, 'package.json')).toMatchObject({ workspaces: ['packages/*'] })
  expect(parse(repo, 'packages/part-23/package.json')).toMatchObject({
    dependencies: { '@office/part-22': '1.0.0' },
  })
})

test('the package inventory includes nested versions and isolated transitive dependencies', async () => {
  await using app = await project()
  await app.write('node_modules/lib/package.json', JSON.stringify({ name: 'lib', version: '2' }))
  await app.write(
    'node_modules/lib/node_modules/lib/package.json',
    JSON.stringify({ name: 'lib', version: '1' }),
  )
  await app.write(
    'node_modules/.bun/util@3/node_modules/@test/util/package.json',
    JSON.stringify({ name: '@test/util', version: '3' }),
  )
  expect(await installedVersions(app)).toEqual(new Set(['lib@1', 'lib@2', '@test/util@3']))
})

test('only the external map annotation may differ from the deployed script', () => {
  const script = 'run()\n'
  const marked = script + '//# debugId=986a60a6-f87e-4c0e-8488-39bad5faa25a\n'
  checkMappedScript(script, script, 'vite')
  checkMappedScript(script, marked, 'bun')
  expect(() => checkMappedScript(script, marked + 'unexpected()', 'bun')).toThrow('changed the script')
  expect(() => checkMappedScript(script, 'other()\n', 'vite')).toThrow('changed the script')
})
