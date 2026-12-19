/** Lower original source once. Bun retains the file's import graph and removes residual TypeScript. */
import type { transform, TransformResult } from '@solidjs/compiler'

import { dependencies } from '../package.json'
import { bindingError, detail, report, SolidError } from './diagnostics'
import type { Settings } from './options'
import { type FileRequest, select, type Source } from './selection'
import type { LinkStyle } from './styles'

/** Defer the native binding until the first owned file needs it. */
async function compiler(): Promise<typeof transform> {
  try {
    return (await import('@solidjs/compiler')).transform
  } catch (cause) {
    throw bindingError('@solidjs/compiler', dependencies['@solidjs/compiler'], cause)
  }
}

/** Keep I/O errors separate from syntax errors. Empty source and empty compiled modules are valid. */
async function compile(file: Source, { generate, hydratable, dev }: Settings): Promise<TransformResult> {
  let source: string
  try {
    source = await Bun.file(file.path).text()
  } catch (cause) {
    throw new SolidError('read', detail(cause).replaceAll(file.path, file.filename), file.filename, cause)
  }
  const transform = await compiler()
  try {
    const result = transform(source, {
      filename: file.filename,
      generate,
      hydratable,
      dev,
      moduleName: '@solidjs/web',
    })
    if (typeof result?.code !== 'string') throw new TypeError('The Solid compiler returned no module text.')
    return result
  } catch (cause) {
    throw new SolidError('transform', detail(cause), file.filename, cause)
  }
}

/** Select the input language before reading. Once selected, an error must stop the loader chain. */
export async function load(
  request: FileRequest,
  settings: Settings,
  styles?: { filter: RegExp; link: LinkStyle },
) {
  try {
    const file = await select(request, settings, styles?.filter)
    if (!file) return
    const { code, css } = await compile(file, settings)
    if (styles && typeof css !== 'string')
      throw new SolidError('transform', 'Missing TSRX stylesheet output.', file.filename)
    const contents = styles && css ? styles.link(file.path, code, css) : code
    const loader: 'js' | 'ts' = file.path.endsWith('.jsx') ? 'js' : 'ts'
    return { contents, loader }
  } catch (error) {
    return report(error)
  }
}
