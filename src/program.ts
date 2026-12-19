/** Decode the native ReactiveScript program at the JSON boundary before offering modules to Bun. */

import { resolve } from 'node:path'

import type { PluginMessage } from 'bun'

import { peerDependencies } from '../package.json'
import { bindingError, detail, SolidError } from './diagnostics'
import type { Settings } from './options'
import { sourceName } from './selection'

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function diagnostic(item: unknown, entry: string, cwd: string): PluginMessage {
  if (
    !object(item) ||
    typeof item['code'] !== 'string' ||
    typeof item['msg'] !== 'string' ||
    typeof item['rule'] !== 'string'
  ) {
    throw new SolidError('transform', 'Malformed ReactiveScript diagnostic.', sourceName(entry, cwd))
  }
  const path = typeof item['file'] === 'string' ? item['file'] : entry
  const file = sourceName(path, cwd)
  const range = item['range']
  const start = object(range) && object(range['start']) ? range['start'] : undefined
  const line = start?.['line'] ?? item['line']
  const column = start?.['column']
  return {
    text: `[solid:check] ${file} ${item['code']} [${item['rule']}] ${item['msg'].replaceAll(path, file)}`,
    location: {
      file,
      ...(typeof line === 'number' && line > 0 ? { line } : {}),
      ...(typeof column === 'number' && column >= 0 ? { column } : {}),
    },
  }
}

/** Code and mappings must come from the same checked input, even when two entries share it. */
interface ModuleOutput {
  code: string
  map: string | null
}

/** One entry owns every compiled dependency and the program stylesheet for this target. */
export class Program {
  /** Distinguish dependencies shared by several programs in one build. */
  readonly suffix: string
  /** Map absolute dependency paths to already lowered JavaScript. */
  readonly modules: ReadonlyMap<string, ModuleOutput>
  /** The published compiler returns one sheet for the entire program. */
  readonly css: string

  constructor(index: number, modules: Map<string, ModuleOutput>, css: string) {
    this.suffix = `?solid-rx-dep=${index}`
    this.modules = modules
    this.css = css
  }
}

/** Reject incomplete output even if the native call succeeded. An empty stylesheet is valid. */
export function decode(
  input: unknown,
  entry: string,
  cwd: string,
  index: number,
): Program | { errors: PluginMessage[] } {
  const file = sourceName(entry, cwd)
  if (object(input)) {
    const diagnostics: unknown = input['diagnostics']
    if (Array.isArray(diagnostics) && diagnostics.length)
      return { errors: diagnostics.map((item) => diagnostic(item, entry, cwd)) }
    if (typeof input['error'] === 'string')
      throw new SolidError('transform', input['error'].replaceAll(entry, file), file)
    const modules = input['modules']
    if (
      typeof input['entry'] === 'string' &&
      resolve(input['entry']) === entry &&
      typeof input['css'] === 'string' &&
      object(modules)
    ) {
      const code = new Map<string, ModuleOutput>()
      for (const [path, output] of Object.entries(modules)) {
        if (!object(output) || typeof output['code'] !== 'string') {
          throw new SolidError('transform', 'Missing ReactiveScript module text.', sourceName(path, cwd))
        }
        code.set(resolve(path), {
          code: output['code'],
          map: typeof output['map'] === 'string' ? output['map'] : null,
        })
      }
      if (code.has(entry)) return new Program(index, code, input['css'])
    }
  }
  throw new SolidError('transform', 'Incomplete ReactiveScript program.', file)
}

/** The SPA flag controls checker rules. The binding chooses hydration separately. */
export async function program(entry: string, settings: Settings, index: number) {
  const { generate, hydratable, cwd } = settings
  const file = sourceName(entry, cwd)
  const { app } = await import('@reactivescript/compiler').catch((cause: unknown) => {
    throw bindingError('@reactivescript/compiler', peerDependencies['@reactivescript/compiler'], cause)
  })
  let input: unknown
  try {
    input = JSON.parse(app(entry, generate, '@solidjs/web', generate === 'dom' && !hydratable))
  } catch (cause) {
    throw new SolidError('transform', detail(cause).replaceAll(entry, file), file, cause)
  }
  return decode(input, entry, cwd, index)
}
