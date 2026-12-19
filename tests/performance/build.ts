/** Measure complete application builds separately from the incremental HTML host. */
import { basename, join } from 'node:path'

import { type ApplicationBuild, buildApplication } from '@earthlings/solid-bun-plugin/application'
import { ApplicationHost } from '@earthlings/solid-bun-plugin/revisions'

import { office, project, required } from '../project'
import { writeSchedule } from '../schedule'
import { type Measurements, now, repeat } from './measure'

export const sizes = [1, 32, 128]

/** Keep the edited leaf and all its siblings reachable from both renderers. */
export async function graph(app: Awaited<ReturnType<typeof project>>, size: number) {
  await app.copyExample()
  const picker = await writeSchedule(app, size, true)
  const children = Array.from({ length: size }, (_, i) => `<Pickers.Picker${i}/>`).join('')
  await app.write(
    'src/Lineup.tsx',
    `import * as Pickers from './all'
    export function Lineup(){return <div id="lineup">${children}</div>}`,
  )
  await app.write('src/pages/index.tsx', "export {Lineup as default} from '../Lineup'")
  return (index: number) => app.write('src/picker0.tsx', picker.replace('Reserve', `Edited-${index}-`))
}

async function transfer(metrics: Measurements, name: string, build: ApplicationBuild) {
  await using host = new ApplicationHost()
  await host.replace(build)
  const main = required(build.assets.scripts[0], 'application entry')
  for (const coding of ['identity', 'gzip', 'br']) {
    let total = 0
    for (const file of build.client.outputs) {
      if (file.kind === 'sourcemap') continue
      const path = '/assets/' + basename(file.path)
      const response = await host.fetch(
        new Request('http://localhost' + path, { headers: { 'Accept-Encoding': coding } }),
      )
      if (!response.ok) throw new Error('Missing public file ' + path)
      const bytes = (await response.bytes()).length
      if (path === main) {
        if (name === 'production' && (response.headers.get('content-encoding') ?? 'identity') !== coding)
          throw new Error('Wrong representation for ' + path)
        metrics.record(`${name}.entry.${coding}`, 'bytes', bytes)
      }
      total += bytes
    }
    metrics.record(`${name}.allAssets.${coding}`, 'bytes', total)
  }
}

/** Use stable source names for payload measurements. */
export async function production(metrics: Measurements) {
  metrics.progress('Measuring the example with and without production asset processing')
  const options = office({ path: (name) => join(import.meta.dir, '../../example', name) })
  await repeat(metrics.runs, async (index) => {
    for (const enabled of index % 2 ? [true, false] : [false, true]) {
      const mode = enabled ? 'production' : 'unoptimized'
      const start = now()
      const result = await buildApplication(
        enabled ? options : { ...options, minify: false, precompress: false },
      )
      if (index) metrics.record(mode + '.build', 'ms', now() - start)
      else await transfer(metrics, mode, result)
    }
  })
}

export async function builds(metrics: Measurements, native = false) {
  const addon = join(import.meta.dir, '../../native/solid.node')
  for (const size of sizes) {
    metrics.progress(
      `Rebuilding both graphs with ${size} components${native ? ' and alternating compilers' : ''}`,
    )
    await using app = await project()
    const edit = await graph(app, size)
    const options = office(app)
    await using host = new ApplicationHost()
    await repeat(metrics.runs, async (index) => {
      await edit(index)
      let first: ApplicationBuild | undefined
      const order = index % 2 ? [true, false] : [false, true]
      for (const useNative of native ? order : [false]) {
        const start = now()
        const build = await buildApplication(useNative ? { ...options, nativeAddon: addon } : options)
        const elapsed = now() - start
        if (
          first &&
          (!Bun.deepEquals(first.manifest, build.manifest, true) ||
            !Bun.deepEquals(first.assets, build.assets, true))
        )
          throw new Error('The two compilers emitted different manifests or asset hashes.')
        first = build
        const installed = await host.replace(build)
        await installed.drained
        const response = await host.fetch(new Request('http://localhost/'))
        if (!response.ok || !(await response.text()).includes(`Edited-${index}-`))
          throw new Error('The rebuilt server missed the edit.')
        if (index) metrics.record(`build.${size}.${useNative ? 'native' : 'ordinary'}`, 'ms', elapsed)
      }
    })
  }
}
