/** Snapshot one build's rendering and selection policy before Bun can start any loads. */

import { realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

import type { Target } from 'bun'

import { SolidError } from './diagnostics'

/** Configure a single browser or server build. */
export interface SolidOptions {
  /** Use `dom` with the browser target and `ssr` with the Bun target. */
  readonly generate: 'dom' | 'ssr'
  /** Enable on both sides of a hydrated page. Defaults to false. */
  readonly hydratable?: boolean
  /** Include Solid's development names and locations. Defaults to false. */
  readonly dev?: boolean
  /** Enable Solid component refresh in Bun's HTML development host. Requires DOM output and dev. */
  readonly refresh?: boolean
  /** Directories relative to the factory's working directory. Defaults to ['src']. Use [] for packages only. */
  readonly sourceRoots?: readonly string[]
  /** Exact names of dependencies that ship JSX. Defaults to an empty list. */
  readonly packages?: readonly string[]
}

/** Absolute roots and copied lists belong to this plugin instance. */
export interface Settings extends Required<SolidOptions> {
  /** Physical working directory used to print local paths. */
  readonly cwd: string
}

const keys = new Set(['generate', 'hydratable', 'dev', 'refresh', 'sourceRoots', 'packages'])
const packageName = /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/

function list(name: 'sourceRoots' | 'packages', values: readonly string[]): string[] {
  if (!Array.isArray(values)) throw new SolidError('setup', `Expected an array for ${name}.`)
  const copy: string[] = []
  for (const value of values) {
    if (
      typeof value !== 'string' ||
      !value.trim() ||
      value.includes('\0') ||
      (name === 'packages' && (!packageName.test(value) || value.length > 214))
    ) {
      throw new SolidError('setup', `Invalid ${name} entry ${String(value)}.`)
    }
    copy.push(value)
  }
  return copy
}

/** Resolve existing links even when a build will create the last path components later. */
export function physical(path: string): string {
  try {
    return realpathSync.native(path)
  } catch (error) {
    const parent = dirname(path)
    if (parent === path || !(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
      throw error
    return join(physical(parent), basename(path))
  }
}

/** Validate JavaScript callers as well as typed consumers. */
export function configure(options: SolidOptions): Settings {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new SolidError('setup', 'Expected an options object with a generate mode.')
  }
  for (const key of Object.keys(options)) {
    if (!keys.has(key)) throw new SolidError('setup', `Unknown option ${key}.`)
  }
  const {
    generate,
    hydratable = false,
    dev = false,
    refresh = false,
    sourceRoots = ['./src'],
    packages = [],
  } = options
  if (generate !== 'dom' && generate !== 'ssr') {
    throw new SolidError('setup', `Expected generate to be dom or ssr. Received ${String(generate)}.`)
  }
  for (const [key, value] of Object.entries({ dev, hydratable, refresh })) {
    if (typeof value !== 'boolean')
      throw new SolidError('setup', `Expected a boolean for ${key}. Received ${String(value)}.`)
  }
  if (refresh && (!dev || generate !== 'dom'))
    throw new SolidError('setup', 'Refresh requires dev and DOM output.')
  const cwd = physical(process.cwd())
  return Object.freeze({
    cwd,
    generate,
    hydratable,
    dev,
    refresh,
    sourceRoots: Object.freeze(list('sourceRoots', sourceRoots).map((root) => physical(resolve(cwd, root)))),
    packages: Object.freeze(list('packages', packages)),
  })
}

/** Reject incompatible renderer helpers before registering any hooks. */
export function checkTarget({ generate }: Settings, target: Target = 'browser'): void {
  const expected = generate === 'dom' ? 'browser' : 'bun'
  if (target !== expected) {
    throw new SolidError(
      'setup',
      `generate "${generate}" requires target "${expected}". Received target "${target}".`,
    )
  }
}
