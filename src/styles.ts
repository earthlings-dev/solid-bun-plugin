/** Route extracted CSS back through Bun so it can resolve relative assets and emit stylesheets. */

import { dirname } from 'node:path'

import type { PluginBuilder } from 'bun'

import { SolidError } from './diagnostics'

/** Link the stylesheet to its owning module without putting CSS or local paths in a specifier. */
export type LinkStyle = (path: string, code: string, css: string) => string

/** Give each build and language its own virtual files. Equal basenames can have different styles. */
export function styles(build: PluginBuilder, namespace: 'solid-tsrx' | 'solid-rx'): LinkStyle {
  const sheets = new Map<string, { contents: string; resolveDir: string }>()
  build.onResolve({ filter: new RegExp('^' + namespace + ':') }, ({ path }) => ({
    namespace,
    path: path.slice(namespace.length + 1),
  }))
  build.onLoad({ namespace, filter: /\.css$/ }, ({ path }) => {
    const sheet = sheets.get(path)
    if (!sheet) throw new SolidError('read', 'Unknown virtual stylesheet.', path)
    return { ...sheet, loader: 'css' }
  })
  return (path, code, css) => {
    if (!css) return code
    const id = `${sheets.size}.css`
    sheets.set(id, { contents: css, resolveDir: dirname(path) })
    return `${code}\nimport "${namespace}:${id}";\n`
  }
}
