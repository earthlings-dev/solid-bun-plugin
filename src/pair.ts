/**
 * Derive a server entry from the browser graph. Only return artifacts when both passes agree.
 * The application decides where to dispatch requests. Building never executes the application.
 */
import { relative, sep } from 'node:path'

import type { ServerFunctionMeta } from '@solidjs/compiler'
import type { BuildConfig, BuildOutput, BunPlugin } from 'bun'

import { components } from './components'
import { SolidError } from './diagnostics'
import type { SolidOptions } from './options'
import { browserProduction } from './production'
import type { Source } from './selection'

/** Build a browser entry and a separate Bun handler in memory, without opening a port. */
export interface ServerFunctionsOptions extends Pick<
  SolidOptions,
  'sourceRoots' | 'packages' | 'hydratable'
> {
  /** Browser entry path relative to the working directory. */
  client: string
  /** Additional package export conditions for both renderers. */
  conditions?: readonly string[]
  /** Minify both artifacts. Production application builds enable this by default. */
  minify?: boolean
  /** Use the built Rust addon for eligible local components. Composed maps use the ordinary compiler. */
  nativeAddon?: string
  /** Opt into bundle maps. Directive modules map only to their transformed text. */
  sourcemap?: BuildConfig['sourcemap']
}

/** A stable wire ID, its compiler metadata, and the portable name of its declaring module. */
export interface ServerFunctionEntry extends ServerFunctionMeta {
  /** Module name relative to the project or qualified by package name. */
  file: string
}

/** Keep all output artifacts so the application can deploy assets separately from the handler. */
export interface ServerFunctionsBuild {
  /** Browser JS, any associated maps, and assets. */
  client: BuildOutput
  /** Bun entry that dispatches through Solid with request-local storage. Keep all outputs private. */
  server: BuildOutput
  /** Sorted client references verified against the registration pass. */
  manifest: readonly ServerFunctionEntry[]
}

/** Import each registration module once, including modules whose exports the application never reads. */
function handler(modules: Iterable<Source>, ids: string[], cwd: string, application?: string) {
  const imports = Array.from(modules, (file) => './' + relative(cwd, file.path).split(sep).join('/')).sort()
  // Dynamic imports keep modules with sideEffects: false alive. Startup checks each ID before serving.
  return `import {getServerFunction,handleServerFunctionRequest} from '@solidjs/web/server-functions/server'
    import {provideRequestEvent} from '@solidjs/web/storage'
    await Promise.all([${imports.map((path) => `import(${JSON.stringify(path)})`).join(',')}])
    for(const id of ${JSON.stringify(ids)}) getServerFunction(id)
    function dispatch(request, options) {
      return handleServerFunctionRequest(request, {provideEvent:provideRequestEvent,...options})
    }
    ${application ?? 'export default dispatch'}`
}

/** Keep diagnostics from the failing target. A failed client build must never start the server build. */
async function bundle(config: BuildConfig) {
  const result = await Bun.build({ ...config, throw: false })
  if (!result.success)
    throw new AggregateError(
      result.logs,
      `${config.target} build failed. ${result.logs.map((log) => log.message).join('\n')}`,
    )
  return result
}

/** The application supplies route modules and builds the private entry from the final browser outputs. */
export interface ApplicationLink {
  banner?: string
  plugins: BunPlugin[]
  entry(client: BuildOutput, ids: readonly string[]): Promise<string>
}

/** The two targets supply their own renderer conditions. */
function additionalConditions(conditions: readonly string[]) {
  if (
    !Array.isArray(conditions) ||
    conditions.some(
      (value) =>
        typeof value !== 'string' ||
        !value.trim() ||
        ['node', 'bun', 'browser', 'worker', 'deno'].includes(value),
    )
  )
    throw new SolidError(
      'setup',
      'Specify only additional export conditions. The paired targets select their own runtime.',
    )
  return Array.from<string>(conditions)
}

/** Compare both reads of every shared script before exposing either application artifact. */
function sharedSource() {
  const snapshot = new Map<string, string>()
  return {
    observe(file: Source, source: string) {
      const previous = snapshot.get(file.path)
      if (previous !== undefined && previous !== source)
        throw new SolidError('check', 'Shared input changed during the build.', file.filename)
      snapshot.set(file.path, source)
    },
  }
}

function byId(a: ServerFunctionEntry, b: ServerFunctionEntry) {
  if (a.id === b.id) return 0
  return a.id < b.id ? -1 : 1
}

/** Build registrations once for both the standalone dispatcher and the integrated server. */
export async function buildPair(
  options: ServerFunctionsOptions,
  app?: ApplicationLink,
): Promise<ServerFunctionsBuild> {
  const {
    client: entry,
    minify = false,
    sourcemap = 'none',
    conditions = [],
    nativeAddon,
    ...selection
  } = options
  const extra = additionalConditions(conditions)
  const cwd = process.cwd()
  const config = { minify, sourcemap, inputSourcemaps: !!sourcemap && sourcemap !== 'none' }
  const modules = new Map<string, Source & { source: string }>()
  const references = new Map<string, ServerFunctionEntry>()
  const shared = app ? sharedSource() : {}
  const client = await bundle({
    ...config,
    ...(minify && browserProduction),
    entrypoints: [entry],
    target: 'browser',
    conditions: ['browser', ...extra],
    ...(app && {
      splitting: true,
      metafile: true,
      publicPath: '/assets/',
      naming: '[name]-[hash].[ext]',
      ...(app.banner && { banner: app.banner }),
    }),
    plugins: [
      ...(app?.plugins ?? []),
      components(
        { ...selection, generate: 'dom' },
        {
          ...shared,
          record(file, source, { functions }) {
            modules.set(file.path, { ...file, source })
            for (const fn of functions) {
              if (references.has(fn.id))
                throw new SolidError('check', `Duplicate server function ID ${fn.id}.`, file.filename)
              references.set(fn.id, { file: file.filename, ...fn })
            }
          },
        },
        nativeAddon,
      ),
    ],
  })
  const manifest = [...references.values()].sort(byId)
  const ids = manifest.map((fn) => fn.id)
  const pending = new Set(ids)
  const path = './solid-server-functions.mjs'
  const server = await bundle({
    ...config,
    entrypoints: [path],
    files: { [path]: handler(modules.values(), ids, cwd, await app?.entry(client, ids)) },
    target: 'bun',
    conditions: ['bun', 'node', ...extra],
    plugins: [
      ...(app?.plugins ?? []),
      components(
        { ...selection, generate: 'ssr' },
        {
          ...shared,
          record(file, source, { functions }) {
            if (modules.get(file.path)?.source !== source)
              throw new SolidError(
                'check',
                'The server module changed or was absent from the client graph.',
                file.filename,
              )
            for (const fn of functions) {
              const expected = references.get(fn.id)
              if (expected?.file !== file.filename || expected.name !== fn.name || !pending.delete(fn.id))
                throw new SolidError('check', `Unexpected server function ${fn.id}.`, file.filename)
            }
          },
        },
        nativeAddon,
      ),
    ],
  })
  if (pending.size)
    throw new SolidError('check', `Missing server registrations for ${[...pending].join(', ')}.`)
  return { client, server, manifest }
}
