/** Convert Bun's final browser output graph to Solid module IDs and an explicit set of public responses. */
import { basename, relative, resolve } from 'node:path'

import type { BuildOutput } from 'bun'

import { SolidError } from './diagnostics'
import type { Assets } from './server'

/** The same spelling is used for lazy module IDs and the server's asset index. */
export function moduleId(path: string) {
  return relative(process.cwd(), resolve(path)).replaceAll('\\', '/')
}

/** Exclude maps and reject ambiguous output URLs before the application can start. */
export async function publicAssets(build: BuildOutput, entry: string) {
  if (!build.metafile) throw new SolidError('check', 'Missing browser output graph.')
  const files = []
  const outputs = new Map<string, string>()
  for (const output of build.outputs) {
    if (output.kind === 'sourcemap') continue
    const name = basename(output.path)
    if (outputs.has(name) || !/^[-\w.]+$/.test(name))
      throw new SolidError('check', 'Invalid or duplicate public filename ' + name)
    const url = '/assets/' + name
    outputs.set(name, url)
    files.push({
      url,
      type: output.type || Bun.file(name).type,
      data: new Uint8Array(await output.arrayBuffer()).toBase64(),
    })
  }
  function lookup(path: string) {
    const url = outputs.get(basename(path))
    if (!url) throw new SolidError('check', 'Missing asset ' + basename(path))
    return url
  }
  const manifest: Assets['manifest'] = {}
  Object.setPrototypeOf(manifest, null)
  const assets: Assets = { styles: [], scripts: [], preloads: [], manifest }
  for (const [path, info] of Object.entries(build.metafile.outputs)) {
    if (!/\.(js|css)$/.test(path)) continue
    const url = lookup(path)
    const imports = info.imports
      .filter((i) => i.kind === 'import-statement' && outputs.has(basename(i.path)))
      .map((i) => lookup(i.path))
    const item = { file: url, imports, ...(info.cssBundle && { css: [lookup(info.cssBundle)] }) }
    manifest[url] = item
    if (info.entryPoint && path.endsWith('.js')) {
      const id = moduleId(info.entryPoint)
      manifest[id] = item
      if (id === moduleId(entry)) {
        assets.scripts.push(url)
        manifest[id] = { ...item, isEntry: true }
      }
    }
  }
  if (assets.scripts.length !== 1)
    throw new SolidError('check', 'Expected one browser entry for ' + moduleId(entry))
  return { files, assets }
}
