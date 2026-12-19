/** Resolve the real Node executable before starting Vite. Some Bun installations alias both commands. */
import { realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { dependencies, devDependencies } from '../../package.json'
import { required } from '../project'
import type { Measurements } from './measure'

const nodeVersion = '27.0.0-alpha.0.4.0'
const npmVersion = '12.2.3'
const bunRevision = 'a04efd85d'

export async function execute(cwd: string, command: string[], mode?: 'development' | 'production') {
  const child = Bun.spawn(command, {
    cwd,
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 180000,
    killSignal: 'SIGKILL',
    ...(mode && { env: { ...process.env, NODE_ENV: mode } }),
  })
  const [status, out, error] = await Promise.all([
    child.exited,
    Bun.readableStreamToText(child.stdout),
    Bun.readableStreamToText(child.stderr),
  ])
  if (status !== 0) throw new Error(`Child exited with status ${status}. ${error || out}`)
  return out.trim()
}

async function nodeTools() {
  const cwd = import.meta.dir
  const fnm = Bun.which('fnm')
  const node = fnm
    ? await execute(cwd, [fnm, 'exec', '--using=' + nodeVersion, 'which', 'node'])
    : required(Bun.which('node'), 'Node.js')
  const npm = realpathSync(join(dirname(node), 'npm'))
  const runtime = await execute(cwd, [node, '--version'])
  if (runtime !== 'v' + nodeVersion || realpathSync(node) === realpathSync(process.execPath))
    throw new Error(`Expected Node ${nodeVersion}. Found ${runtime}.`)
  const packageManager = await execute(cwd, [node, npm, '--version'])
  if (packageManager !== npmVersion) throw new Error(`Expected npm ${npmVersion}. Found ${packageManager}.`)
  return { node, npm, runtime, packageManager }
}

export type Toolchain = Awaited<ReturnType<typeof nodeTools>>

export async function toolchain() {
  if (!Bun.revision.startsWith(bunRevision))
    throw new Error(`Expected Bun revision ${bunRevision}. Found ${Bun.revision}.`)
  const tools = await nodeTools()
  const versions: Record<string, string> = { node: tools.runtime, npm: tools.packageManager }
  for (const [name, pin] of Object.entries({ ...dependencies, ...devDependencies })) {
    const pkg: unknown = await Bun.file(
      join(import.meta.dir, '../../node_modules', name, 'package.json'),
    ).json()
    if (!pkg || typeof pkg !== 'object' || !('version' in pkg) || pkg.version !== pin)
      throw new Error(`Expected ${name} ${pin}. Install the frozen lockfile.`)
    versions[name] = pin
  }
  const lock = await Bun.file(join(import.meta.dir, '../../bun.lock')).bytes()
  versions['lockfile'] = new Bun.CryptoHasher('sha256').update(lock).digest('hex')
  return { tools, versions }
}

export async function qualify(metrics: Measurements) {
  metrics.progress('Checking the Bun revision, Node, npm, Vite, and Solid versions')
  const { tools, versions } = await toolchain()
  const workload = new Bun.CryptoHasher('sha256')
  const root = join(import.meta.dir, '../..')
  const files = new Bun.Glob('example/src/**/*').scanSync({ cwd: root, onlyFiles: true })
  for (const path of [
    ...files,
    'example/dev.html',
    'example/options.ts',
    'tests/schedule.ts',
    'src/document.ts',
  ].sort()) {
    workload
      .update(path)
      .update('\0')
      .update(await Bun.file(join(root, path)).bytes())
      .update('\0')
  }
  metrics.fixtures['application'] = workload.digest('hex')
  Object.assign(metrics.tools, versions)
  return tools
}
