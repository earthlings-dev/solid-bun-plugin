/** Keep every ReactiveScript dependency attached to the program that checked and compiled it. */

import { resolve } from 'node:path'

import type { BunPlugin } from 'bun'

import { report, SolidError } from './diagnostics'
import { mapsEnabled, withMap } from './maps'
import { checkTarget, configure, physical, type SolidOptions } from './options'
import { Program, program } from './program'
import { ordinary, sourceName } from './selection'
import { styles } from './styles'

/** Choose one renderer and explicitly name the roots of the programs to check. */
export interface ReactiveScriptOptions extends Pick<SolidOptions, 'generate' | 'hydratable'> {
  /** Application entry files relative to the factory's working directory. Omit their dependencies. */
  readonly entries: readonly string[]
}

const filter = /\.rx$/

/**
 * Compile complete ReactiveScript programs with the optional `@reactivescript/compiler` peer.
 * Use with `Bun.build`. A fresh build checks all reachable dependencies again.
 */
export function reactiveScript(options: ReactiveScriptOptions): BunPlugin {
  if (
    !options ||
    !Array.isArray(options.entries) ||
    !options.entries.length ||
    Object.keys(options).some((key) => !['generate', 'hydratable', 'entries'].includes(key))
  ) {
    throw new SolidError(
      'setup',
      'Expected generate, optional hydratable, and a nonempty list of ReactiveScript entries.',
    )
  }
  const { entries, ...renderer } = options
  const settings = configure({ ...renderer, sourceRoots: [] })
  const roots = entries.map((entry) => {
    if (typeof entry !== 'string' || !filter.test(entry) || entry.includes('\0'))
      throw new SolidError('setup', 'Expected a .rx entry file.')
    return physical(resolve(settings.cwd, entry))
  })
  return {
    name: 'solid-rx',
    setup(build) {
      checkTarget(settings, build.config.target)
      const maps = mapsEnabled(build.config)
      const link = styles(build, 'solid-rx')
      // Bun passes the importing module's program to this callback. The suffix separates shared dependencies.
      build.onResolve({ namespace: 'file', filter }, ({ path, resolveDir, pluginData }) => {
        if (!(pluginData instanceof Program)) return
        const dependency = resolve(resolveDir, path)
        if (!pluginData.modules.has(dependency)) {
          throw new SolidError(
            'transform',
            'Dependency missing from the checked program.',
            sourceName(dependency, settings.cwd),
          )
        }
        return { path: dependency, suffix: pluginData.suffix, pluginData }
      })
      build.onLoad({ namespace: 'file', filter }, async (request) => {
        try {
          const { path } = request
          const pluginData: unknown = request.pluginData
          const dependency = pluginData instanceof Program && request.suffix === pluginData.suffix
          if (!dependency && !ordinary(request)) return
          const file = dependency ? path : physical(path)
          const index = roots.indexOf(file)
          if (!dependency && index < 0) return
          const output = dependency ? pluginData : await program(file, settings, index)
          if (!(output instanceof Program)) return output
          const module = output.modules.get(file)
          if (module === undefined)
            throw new SolidError('transform', 'Missing checked module.', sourceName(file, settings.cwd))
          const text = dependency ? module.code : link(file, module.code, output.css)
          return {
            contents: maps
              ? withMap(text, module.map, { path: file, filename: sourceName(file, settings.cwd) })
              : text,
            loader: 'js',
            pluginData: output,
          }
        } catch (error) {
          return report(error)
        }
      })
    },
  }
}
