/** Keep the script and its source map together as Bun emitted them. */
import { components } from './components'
import type { SolidOptions } from './options'
import { browserProduction } from './production'

/** Compile one browser entry with the same source selection rules as solid(). */
export interface BrowserScriptOptions extends Pick<SolidOptions, 'sourceRoots' | 'packages' | 'hydratable'> {
  /** Path relative to the current working directory. */
  entrypoint: string
  /** Return a separate v3 JSON map with original source contents. Defaults to false. */
  sourcemap?: boolean
}

/**
 * Return a minified ES module and an optional external source map. The caller owns filenames and delivery.
 * Bun handles linking, tree shaking, and minification. Use Bun.build directly for additional assets.
 * @example
 * const {code}=await buildBrowserScript({entrypoint:'src/client.tsx'})
 * await Bun.write('dist/client.js',code)
 */
export async function buildBrowserScript({
  entrypoint,
  sourcemap = false,
  ...selection
}: BrowserScriptOptions): Promise<{ code: string; map?: string }> {
  if (typeof entrypoint !== 'string' || !entrypoint.trim() || typeof sourcemap !== 'boolean')
    throw new TypeError('Expected a browser entrypoint and an optional boolean sourcemap.')
  const output = await Bun.build({
    ...browserProduction,
    entrypoints: [entrypoint],
    target: 'browser',
    sourcemap: sourcemap ? 'external' : 'none',
    inputSourcemaps: sourcemap,
    plugins: [components({ ...selection, generate: 'dom' })],
  })
  const scripts = output.outputs.filter((asset) => asset.kind !== 'sourcemap')
  const script = scripts[0]
  if (scripts.length !== 1 || script?.kind !== 'entry-point' || !script.path.endsWith('.js'))
    throw new Error('Expected a single browser script. Use Bun.build with solid() for additional assets.')
  const code = await script.text()
  if (!sourcemap) return { code }
  const map = output.outputs.find((asset) => asset.kind === 'sourcemap')
  if (!map) throw new Error('Bun did not emit a browser map.')
  return { code, map: await map.text() }
}
