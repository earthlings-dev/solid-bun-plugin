/** Classify physical files before reading their source. Only accepted files may reach the compiler. */

import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'

import type { OnLoadArgs } from 'bun'

import { SolidError } from './diagnostics'
import { physical, type Settings } from './options'

/** A local read path and an independent name safe for emitted source labels. */
export interface Source {
  /** File on disk, with all symlinks resolved. */
  readonly path: string
  /** Project-relative or package-qualified name with the original extension. */
  readonly filename: string
  /** Package modules use the JavaScript adapter even when their physical path is outside node_modules. */
  readonly package?: true
}

/** The subset of a Bun request that can affect JSX or language ownership. */
export type FileRequest = Pick<OnLoadArgs, 'path' | 'namespace' | 'suffix' | 'with'>

/** Only these extensions contain Solid JSX in the base plugin. */
export const jsx = /\.[jt]sx$/

/** A server directive can also appear in a module without JSX. */
export const scripts = /\.[jt]sx?$/

/** Special representations belong to the requesting loader, even if the path ends in JSX. */
export function ordinary(request: FileRequest): boolean {
  return (
    request.namespace === 'file' &&
    !request.suffix &&
    !/[?#]/.test(request.path) &&
    (!request.with || Object.keys(request.with).length === 0)
  )
}

function inside(root: string, path: string): boolean {
  const rest = relative(root, path)
  return rest !== '..' && !rest.startsWith('..' + sep) && !isAbsolute(rest)
}

function portable(path: string): string {
  return path.split(sep).join('/')
}

/** Keep source names relative even for workspaces outside the project. */
export function sourceName(path: string, cwd: string, root = dirname(path)): string {
  return portable(inside(cwd, path) ? relative(cwd, path) : join(basename(root), relative(root, path)))
}

/** Use the closest manifest for workspaces. Never inherit an enclosing package across node_modules. */
async function packageFile(path: string, options: Settings): Promise<Source | undefined> {
  let directory = dirname(path)
  while (
    directory !== dirname(directory) &&
    directory !== options.cwd &&
    basename(directory) !== 'node_modules'
  ) {
    const file = Bun.file(join(directory, 'package.json'))
    if (await file.exists()) {
      let manifest: unknown
      try {
        manifest = await file.json()
      } catch (error) {
        throw new SolidError(
          'read',
          'Cannot parse the package manifest.',
          basename(directory) + '/package.json',
          error,
        )
      }
      if (
        manifest &&
        typeof manifest === 'object' &&
        'name' in manifest &&
        typeof manifest.name === 'string'
      ) {
        if (options.packages.includes(manifest.name)) {
          return { path, filename: manifest.name + '/' + portable(relative(directory, path)), package: true }
        }
        return
      }
    }
    directory = dirname(directory)
  }
  return undefined
}

/** Match whole directories and exact package names. A dependency always needs an explicit opt-in. */
export async function select(
  request: FileRequest,
  options: Settings,
  filter = jsx,
): Promise<Source | undefined> {
  if (
    !filter.test(request.path) ||
    !ordinary(request) ||
    (!options.sourceRoots.length && !options.packages.length)
  )
    return
  const path = physical(request.path)
  const root = options.sourceRoots.find((dir) => inside(dir, path))
  if (root && ![path, request.path].some((file) => file.split(sep).includes('node_modules'))) {
    return { path, filename: sourceName(path, options.cwd, root) }
  }
  return options.packages.length ? packageFile(path, options) : undefined
}
