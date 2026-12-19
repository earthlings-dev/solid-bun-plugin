/** Compare linked applications and keep the attribution builds outside the timing interval. */
import { compressed } from '../../src/assets'
import { project, required, sourceMap } from '../project'
import { attribute } from './attribution'
import { type Measurements, now, repeat } from './measure'
import {
  type Builder,
  builders,
  buildTarget,
  checkMappedScript,
  graphSizes,
  prepareGraph,
  prepareOffice,
  type Project,
} from './targets'
import type { Toolchain } from './toolchain'

function sizes(data: Uint8Array<ArrayBuffer>) {
  const { br, gzip } = compressed(data)
  return { identity: data.byteLength, gzip: gzip.byteLength, br: br.byteLength }
}

async function javascript(app: Project, dir: string) {
  const files = Array.from(new Bun.Glob('**/*.js').scanSync({ cwd: app.path(dir) })).sort()
  if (!files.length) throw new Error('Missing public JavaScript in ' + dir)
  const total = { identity: 0, gzip: 0, br: 0 }
  for (const file of files) {
    const data = await Bun.file(app.path(dir + '/' + file)).bytes()
    const weights = sizes(data)
    total.identity += weights.identity
    total.gzip += weights.gzip
    total.br += weights.br
  }
  return { total, files }
}

async function trace(app: Project, tools: Toolchain, builder: Builder, control?: 'standard' | 'unshaken') {
  const dir = builder + '-client'
  const file = app.path(dir + '/client.js')
  if (control) await buildTarget(app, tools, builder, 'graph', control)
  const deployed = await Bun.file(file).text()
  const { total, files } = await javascript(app, dir)
  if (files.length !== 1) throw new Error('Expected one linked module for the component graph.')
  await buildTarget(app, tools, builder, 'trace', control)
  checkMappedScript(deployed, await Bun.file(file).text(), builder)
  const map = await sourceMap(Bun.file(file + '.map'))
  return { ...total, ...attribute(deployed, map) }
}

type Trace = Awaited<ReturnType<typeof trace>>

/** The declaration delta and the remaining code together account for every mapped byte in a module. */
export function difference(left: Trace, right: Trace) {
  const modules = new Map<string, number>()
  const exports = new Map<string, number>()
  function add(module: Trace['modules'][number], scale: number) {
    const { id, bytes, retained } = module
    modules.set(id, (modules.get(id) ?? 0) + scale * bytes)
    let other = bytes
    for (const declaration of retained) {
      const key = id + '#' + declaration.names.join('|')
      exports.set(key, (exports.get(key) ?? 0) + scale * declaration.bytes)
      other -= declaration.bytes
    }
    const rest = id + '#<other>'
    if (other < 0) throw new Error('Overlapping export spans in ' + id)
    if (other) exports.set(rest, (exports.get(rest) ?? 0) + scale * other)
  }
  for (const [scale, version] of [
    [1, left],
    [-1, right],
  ] as const) {
    for (const module of version.modules) add(module, scale)
  }
  const ordered = (entries: Map<string, number>) =>
    Object.fromEntries([...entries].sort((a, b) => b[1] - a[1]))
  return {
    identity: left.identity - right.identity,
    br: left.br - right.br,
    gzip: left.gzip - right.gzip,
    unmapped: left.unmapped - right.unmapped,
    byModule: ordered(modules),
    byExport: ordered(exports),
  }
}

async function explain(app: Project, tools: Toolchain) {
  const bun = await trace(app, tools, 'bun')
  const vite = await trace(app, tools, 'vite')
  const standard = await trace(app, tools, 'bun', 'standard')
  const unshaken = await trace(app, tools, 'bun', 'unshaken')
  return {
    bun,
    vite,
    standard,
    unshaken,
    vsVite: difference(bun, vite),
    restructuring: difference(bun, standard),
    treeShaking: difference(bun, unshaken),
  }
}

async function buildBoth(
  metrics: Measurements,
  app: Project,
  tools: Toolchain,
  name: string,
  office: boolean,
) {
  await repeat(metrics.runs, async (index) => {
    for (const builder of index % 2 ? builders.toReversed() : builders) {
      metrics.progress(`Building ${name} with ${builder} (${index}/${metrics.runs}, zero warms up)`)
      const start = now()
      await buildTarget(app, tools, builder, office ? 'office' : 'graph')
      if (index) metrics.record(`${name}.${builder}.build`, 'ms', now() - start)
    }
  })
  for (const builder of builders) {
    const appDir = builder === 'bun' ? 'bun-app/client' : 'dist/client'
    const { total, files } = await javascript(app, office ? appDir : builder + '-client')
    metrics.evidence[`${name}.${builder}.scripts`] = files
    for (const [coding, bytes] of Object.entries(total))
      metrics.record(`${name}.${builder}.${coding}`, 'bytes', bytes)
  }
  for (const key of ['build', 'br', 'gzip', 'identity']) {
    metrics.pair(`${name}.bun.${key}`, `${name}.vite.${key}`)
  }
}

export async function bundles(metrics: Measurements, tools: Toolchain) {
  for (const size of graphSizes) {
    await using app = await project()
    await prepareGraph(app, size)
    const name = `graph.${size}`
    await buildBoth(metrics, app, tools, name, false)
    metrics.progress(`Mapping linked code to declarations in ${name} and isolating Bun optimizer decisions`)
    metrics.evidence[name] = await explain(app, tools)
  }
  await using app = await project()
  await prepareOffice(app)
  await buildBoth(metrics, app, tools, 'office', true)
}

/** The user-visible transfer budget applies to each equivalent graph and both compressed representations. */
export function overBudget(metrics: ReturnType<Measurements['report']>['metrics']) {
  const exceeded: string[] = []
  for (const size of graphSizes) {
    for (const encoding of ['gzip', 'br']) {
      const subject = `graph.${size}.bun.${encoding}`
      const reference = `graph.${size}.vite.${encoding}`
      if (required(metrics[subject], subject).median > required(metrics[reference], reference).median)
        exceeded.push(subject)
    }
  }
  return exceeded
}
