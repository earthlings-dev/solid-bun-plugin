/** Keep every build in a fresh project below this checkout so Bun resolves the real dependencies. */
import { cp, mkdtemp, rm } from 'node:fs/promises'
import type { SourceMapPayload } from 'node:module'
import { basename, join, relative } from 'node:path'

import type { BuildOutput } from 'bun'

import { options } from '../example/options'

/** Point both entries and page discovery at the same copy of the example. */
export function office(app: Pick<Awaited<ReturnType<typeof project>>, 'path'>) {
  return {
    ...options,
    client: app.path(options.client),
    server: app.path(options.server),
    pages: app.path(required(options.pages, 'example pages')),
    sourceRoots: [app.path('src')],
  }
}

/** Require a real value when the following assertion depends on a particular runtime resource. */
export function required<T>(value: T | null | undefined, label: string): T {
  if (value === undefined || value === null) throw new Error(`Missing ${label}.`)
  return value
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry: unknown) => typeof entry === 'string')
}

/** Validate emitted maps before passing them to the stack decoder. Bun omits optional paths. */
export async function sourceMap(artifact: Blob | null | undefined): Promise<SourceMapPayload> {
  const input: unknown = await required(artifact, 'source map').json()
  if (
    !input ||
    typeof input !== 'object' ||
    !('version' in input) ||
    input.version !== 3 ||
    !('mappings' in input) ||
    typeof input.mappings !== 'string' ||
    !('sources' in input) ||
    !strings(input.sources) ||
    !('sourcesContent' in input) ||
    !strings(input.sourcesContent) ||
    !('names' in input) ||
    !strings(input.names)
  )
    throw new TypeError('Expected a v3 source map with source contents.')
  return {
    ...input,
    version: input.version,
    mappings: input.mappings,
    sources: input.sources,
    sourcesContent: input.sourcesContent,
    names: input.names,
    sourceRoot: 'sourceRoot' in input && typeof input.sourceRoot === 'string' ? input.sourceRoot : '',
    file: 'file' in input && typeof input.file === 'string' ? input.file : '',
  }
}

/** Execute only this invocation's successful bundle under a unique import identity. */
export async function execute(result: BuildOutput) {
  const entry = result.outputs.find((file) => file.kind === 'entry-point')
  if (!result.success || !entry) throw new AggregateError(result.logs, 'Missing executable bundle.')
  const url = URL.createObjectURL(entry)
  try {
    const module: unknown = await import(url)
    if (!module || typeof module !== 'object' || !('default' in module))
      throw new TypeError('Missing default export.')
    return module.default
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** Own a scratch project until all its servers and builds finish. */
export async function project() {
  const dir = await mkdtemp(join(import.meta.dir, '.tmp-'))
  return {
    dir,
    path: (name: string) => join(dir, name),
    write: (name: string, text: string) => Bun.write(join(dir, name), text),
    async copyExample() {
      await cp(join(import.meta.dir, '../example'), dir, {
        recursive: true,
        filter: (path) => basename(path) !== 'dist',
      })
      const config = Bun.file(join(dir, 'tsconfig.json'))
      const settings: unknown = await config.json()
      if (!settings || typeof settings !== 'object' || Array.isArray(settings))
        throw new TypeError('Expected an example configuration object.')
      await Bun.write(
        config,
        JSON.stringify({ ...settings, extends: relative(dir, join(import.meta.dir, '../tsconfig.json')) }),
      )
    },
    async [Symbol.asyncDispose]() {
      await rm(dir, { recursive: true, force: true })
    },
  }
}

/** Run the actual application in a fresh Bun process and wait for its ephemeral loopback address. */
export async function serve(cwd: string, ...args: string[]) {
  return launch(cwd, [process.execPath, ...args])
}

/** Run a copied executable from a directory with no application files and no bun on PATH. */
export async function launch(
  cwd: string,
  command: string[],
  standalone = false,
  mode?: 'production' | 'development',
) {
  const start = performance.now()
  const child = Bun.spawn(command, {
    cwd,
    env: standalone
      ? { PATH: '', PORT: '0' }
      : { ...process.env, PORT: '0', ...(mode && { NODE_ENV: mode }) },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  let log = ''
  const ready = Promise.withResolvers<string>()
  async function drain(stream: ReadableStream<Uint8Array>) {
    const decoder = new TextDecoder()
    for await (const bytes of stream) {
      log += decoder.decode(bytes, { stream: true })
      const url = log.match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0]
      if (url) ready.resolve(url)
    }
  }
  const done = Promise.all([child.exited, drain(child.stdout), drain(child.stderr)])
  void done.then(() => ready.reject(new Error(log || 'Server stopped before startup.')), ready.reject)
  const timer = setTimeout(() => ready.reject(new Error('Server startup timed out. ' + log)), 10000)
  async function close() {
    child.kill()
    await done
  }
  try {
    const url = await ready.promise
    return { url, startup: performance.now() - start, logs: () => log, [Symbol.asyncDispose]: close }
  } catch (error) {
    await close()
    throw error
  } finally {
    clearTimeout(timer)
  }
}
