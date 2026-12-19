/** Install a Bun runtime loader before application imports. The process owns the loader until exit. */
import { isServer } from '@solidjs/web'

import { compile } from './compile'
import { SolidError } from './diagnostics'
import { configure, type SolidOptions } from './options'
import { scripts } from './selection'

const key = Symbol.for('@earthlings/solid-bun-plugin/runtime')

/**
 * Register once in a preload. Importing this module leaves the loader alone.
 * Choose SSR for direct Bun execution. DOM tests need browser conditions and a DOM provider first.
 * @throws SolidError for a second registration or a renderer that disagrees with Solid's runtime.
 * @example
 * registerSolid({generate: 'ssr'})
 */
export function registerSolid(options: SolidOptions): void {
  const settings = configure(options)
  if (settings.refresh) throw new SolidError('setup', 'Refresh requires the HTML development host.')
  if (Reflect.has(globalThis, key))
    throw new SolidError('setup', 'Solid is already registered in this runtime.')
  if ((settings.generate === 'ssr') !== isServer)
    throw new SolidError(
      'setup',
      `Solid resolved the ${isServer ? 'server' : 'browser'} runtime for ${settings.generate} output. Check Bun's export conditions.`,
    )
  if (!isServer && !('document' in globalThis))
    throw new SolidError('setup', 'Install a DOM environment before registering the browser renderer.')
  // Bun treats plugin contents as virtual source. Its URL loader watches the underlying file.
  const watching = process.execArgv.some((arg) => arg === '--watch' || arg === '--hot')
  const stages = watching
    ? {
        track: async (path: string) => {
          await import(path + '?url')
        },
      }
    : {}
  Bun.plugin({
    name: 'solid-runtime',
    setup(build) {
      build.onLoad({ filter: scripts, namespace: 'file' }, ({ path }) =>
        compile({ path, namespace: 'file' }, settings, stages),
      )
    },
  })
  Reflect.set(globalThis, key, true)
}
