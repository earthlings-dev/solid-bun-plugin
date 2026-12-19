/** Lock resolution and cache priming happen before either package manager is timed. */
import { readdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'

import { dependencies, devDependencies } from '../../package.json'
import { project, required } from '../project'
import { type Measurements, now, repeat } from './measure'
import type { Project } from './targets'
import { execute, type Toolchain } from './toolchain'

const managers = ['bun', 'npm'] as const
const workspaceCount = 24
type Manager = (typeof managers)[number]
type Profile = 'application' | 'monorepo'
type Pins = Record<string, string>
const runtime = {
  'solid-js': devDependencies['solid-js'],
  '@solidjs/web': devDependencies['@solidjs/web'],
  '@solidjs/router': devDependencies['@solidjs/router'],
  '@solidjs/signals': devDependencies['@solidjs/signals'],
}
const checkers = { typescript: '5.9.3', eslint: '9.39.1', 'typescript-eslint': '8.48.1', prettier: '3.7.4' }
const tests = {
  vitest: '4.1.6',
  '@vitest/coverage-v8': '4.1.6',
  '@playwright/test': devDependencies.playwright,
}
const application = {
  ...dependencies,
  ...devDependencies,
  ...checkers,
  ...tests,
  '@solidjs/start-devtools': '1.0.1',
}

/** Each workspace imports its predecessor. The root reaches the entire chain through the last one. */
export function installGraph(profile: Profile) {
  const files = new Map<string, string>()
  const workspace = profile === 'monorepo'
  const name = 'performance-' + profile
  files.set(
    'package.json',
    JSON.stringify(
      {
        name,
        version: '1.0.0',
        private: true,
        type: 'module',
        ...(workspace
          ? {
              workspaces: ['packages/*'],
              dependencies: { [`@office/part-${workspaceCount - 1}`]: '1.0.0' },
              devDependencies: { ...checkers, ...tests },
            }
          : { dependencies: application }),
      },
      null,
      2,
    ),
  )
  if (workspace) {
    const packages: Pins[] = [
      runtime,
      application,
      { ...tests, jsdom: '27.2.0' },
      { ...checkers, 'eslint-plugin-import': '2.32.0' },
      { typedoc: '0.28.14', typescript: checkers.typescript },
      { tsup: '8.5.1', ...dependencies },
    ]
    for (let i = 0; i < workspaceCount; i++) {
      const group = required(packages[i % packages.length], 'workspace dependencies')
      const local = i ? { ['@office/part-' + (i - 1).toString()]: '1.0.0' } : {}
      files.set(
        `packages/part-${i}/package.json`,
        JSON.stringify(
          {
            name: `@office/part-${i}`,
            version: '1.0.0',
            private: true,
            dependencies: { ...group, ...local },
          },
          null,
          2,
        ),
      )
    }
  }
  return files
}

async function materialize(app: Project, files: Map<string, string>) {
  for (const [file, contents] of files) await app.write(file, contents)
}

function command(
  tools: Toolchain,
  manager: Manager,
  phase: 'resolve' | 'clean' | 'existing',
  offline: boolean,
) {
  const network = offline ? ['--offline'] : []
  if (manager === 'bun')
    return [
      process.execPath,
      'install',
      '--ignore-scripts',
      ...network,
      phase === 'resolve' ? '--lockfile-only' : '--frozen-lockfile',
    ]
  return [
    tools.node,
    tools.npm,
    phase === 'clean' ? 'ci' : 'install',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    ...network,
    ...(phase === 'resolve' ? ['--package-lock-only'] : []),
  ]
}

function digest(text: string) {
  return new Bun.CryptoHasher('sha256').update(text).digest('hex')
}

async function resolve(files: Map<string, string>, tools: Toolchain) {
  await using app = await project()
  await materialize(app, files)
  await execute(app.dir, command(tools, 'npm', 'resolve', false))
  const npm = await Bun.file(app.path('package-lock.json')).text()
  await execute(app.dir, command(tools, 'bun', 'resolve', false))
  const bun = await Bun.file(app.path('bun.lock')).text()
  return { npm, bun }
}

/** Visit installed directories once, including workspace links and nested versions. */
export async function installedVersions(app: Project) {
  const seen = new Set<string>()
  const packages = new Set<string>()
  async function visit(dir: string): Promise<void> {
    const path = await realpath(dir)
    if (seen.has(path)) return
    seen.add(path)
    const entry: unknown = await Bun.file(join(path, 'package.json')).json()
    if (
      !entry ||
      typeof entry !== 'object' ||
      !('name' in entry) ||
      typeof entry.name !== 'string' ||
      !('version' in entry) ||
      typeof entry.version !== 'string'
    )
      throw new Error('Invalid installed package identity.')
    packages.add(entry.name + '@' + entry.version)
    await scan(join(path, 'node_modules'))
  }
  async function scan(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true }).catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return []
      throw error
    })
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.isFile()) continue
      const path = join(dir, entry.name)
      if (entry.name.startsWith('@')) await scan(path)
      else await visit(path)
    }
  }
  await scan(app.path('node_modules'))
  // Isolated installs place transitive dependencies beside each package in the store.
  const store = new Bun.Glob('node_modules/.bun/*/node_modules')
  for (const directory of store.scanSync({ cwd: app.dir, onlyFiles: false, dot: true })) {
    await scan(app.path(directory))
  }
  return packages
}

async function install(
  metrics: Measurements,
  tools: Toolchain,
  profile: Profile,
  manager: Manager,
  lock: string,
  index: number,
) {
  await using app = await project()
  await materialize(app, installGraph(profile))
  const path = manager === 'bun' ? 'bun.lock' : 'package-lock.json'
  await app.write(path, lock)
  let graph: Set<string> | undefined
  for (const phase of ['clean', 'existing'] as const) {
    metrics.progress(`${manager} ${profile} ${phase} install (${index}/${metrics.runs}, zero primes caches)`)
    const args = command(tools, manager, phase, index !== 0)
    const start = now()
    await execute(app.dir, args)
    if (index) metrics.record(`${profile}.${manager}.${phase}`, 'ms', now() - start)
    if ((await Bun.file(app.path(path)).text()) !== lock)
      throw new Error(`${manager} changed its ${profile} lockfile.`)
    const current = await installedVersions(app)
    if (graph && !Bun.deepEquals(graph, current, true))
      throw new Error('An existing install changed the package graph.')
    graph = current
  }
  return required(graph, 'installed dependencies')
}

function checkPackages(installed: Set<string>, profile: Profile, manager: Manager) {
  for (const [name, pin] of Object.entries(application)) {
    if (!installed.has(name + '@' + pin)) throw new Error(`${manager} omitted ${name} ${pin}.`)
  }
  if (profile === 'monorepo') {
    for (let i = 0; i < workspaceCount; i++) {
      if (!installed.has(`@office/part-${i}@1.0.0`)) throw new Error(`Missing workspace link ${i}.`)
    }
  }
}

/** Alternate managers after priming each cache. Validate the installed set after every command. */
export async function installs(metrics: Measurements, tools: Toolchain) {
  for (const profile of ['application', 'monorepo'] as const) {
    metrics.progress('Resolving npm and Bun lockfiles for ' + profile)
    const locks = await resolve(installGraph(profile), tools)
    const graphs = new Map<string, Set<string>>()
    await repeat(metrics.runs, async (index) => {
      for (const manager of index % 2 ? managers : managers.toReversed()) {
        const installed = await install(metrics, tools, profile, manager, locks[manager], index)
        checkPackages(installed, profile, manager)
        if (!index) {
          graphs.set(manager, installed)
          metrics.fixtures[profile + '.' + manager] = digest([...installed].sort().join('\n'))
          metrics.evidence[profile + '.' + manager] = {
            versions: installed.size,
            lock: digest(locks[manager]),
          }
        } else if (!Bun.deepEquals(graphs.get(manager), installed, true))
          throw new Error('Dependency versions changed between runs.')
      }
    })
    const bun = required(graphs.get('bun'), 'Bun packages')
    const npm = required(graphs.get('npm'), 'npm packages')
    metrics.evidence[profile + '.differences'] = {
      onlyBun: [...bun.difference(npm)].sort(),
      onlyNpm: [...npm.difference(bun)].sort(),
    }
    for (const phase of ['clean', 'existing'])
      metrics.pair(`${profile}.bun.${phase}`, `${profile}.npm.${phase}`)
  }
}
