/** Keep every build in a fresh project below this checkout so Bun resolves the real dependencies. */
import { cp, mkdtemp, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'

import type { BuildOutput } from 'bun'

/** Execute only this invocation's successful bundle under a unique import identity. */
export async function execute(result: BuildOutput) {
  const entry = result.outputs.find((file) => file.kind === 'entry-point')
  if (!result.success || !entry) throw new AggregateError(result.logs, 'Missing executable bundle.')
  const url = URL.createObjectURL(entry)
  try {
    const module = (await import(url)) as { default: unknown }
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
    },
    async [Symbol.asyncDispose]() {
      await rm(dir, { recursive: true, force: true })
    },
  }
}

/** Run the actual application in a fresh Bun process and wait for its ephemeral loopback address. */
export async function serve(cwd: string, ...args: string[]) {
  const child = Bun.spawn([process.execPath, ...args], {
    cwd,
    env: { ...process.env, PORT: '0' },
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
    return { url, logs: () => log, [Symbol.asyncDispose]: close }
  } catch (error) {
    await close()
    throw error
  } finally {
    clearTimeout(timer)
  }
}
