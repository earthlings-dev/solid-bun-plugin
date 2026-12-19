/** Register the same parser hook for standalone and coordinated builds. */
import type { ServerFunctionMeta } from '@solidjs/compiler'
import type { PluginBuilder } from 'bun'

import type { Directives } from './compile'
import { SolidError } from './diagnostics'
import type { Settings, SolidOptions } from './options'
import { jsx, type Source } from './selection'

interface Binding {
  configure(
    roots: readonly string[],
    cwd: string,
    generate: SolidOptions['generate'],
    hydratable: boolean,
    dev: boolean,
  ): unknown
}

function isBinding(module: unknown): module is Binding {
  return (
    typeof module === 'object' &&
    module !== null &&
    'configure' in module &&
    typeof module.configure === 'function'
  )
}

interface Captured {
  path: string
  source: string
  functions?: ServerFunctionMeta[]
}

function reference(input: unknown): input is ServerFunctionMeta {
  return (
    !!input &&
    typeof input === 'object' &&
    'id' in input &&
    typeof input.id === 'string' &&
    'name' in input &&
    typeof input.name === 'string' &&
    'exports' in input &&
    Array.isArray(input.exports) &&
    input.exports.every((name: unknown) => typeof name === 'string')
  )
}

function captured(input: unknown): input is Captured {
  return (
    !!input &&
    typeof input === 'object' &&
    'path' in input &&
    typeof input.path === 'string' &&
    'source' in input &&
    typeof input.source === 'string' &&
    (!('functions' in input) || (Array.isArray(input.functions) && input.functions.every(reference)))
  )
}

interface PairedBinding extends Binding {
  capture(external: unknown): unknown
  inputs(receiver: unknown): unknown
}

function paired(binding: Binding): binding is PairedBinding {
  return (
    'capture' in binding &&
    typeof binding.capture === 'function' &&
    'inputs' in binding &&
    typeof binding.inputs === 'function'
  )
}

/** An older addon must fail before the browser can publish an unchecked component. */
function capture(binding: Binding, external: unknown) {
  if (!paired(binding)) throw new SolidError('binding', 'Rebuild the native addon for coordinated builds.')
  const queue: unknown = binding.capture(external)
  return () => {
    const records: unknown = binding.inputs(queue)
    if (!Array.isArray(records) || !records.every(captured))
      throw new SolidError('binding', 'Invalid native compiler observations.')
    return records
  }
}

/** Keep the addon and each renderer's settings alive for the duration of the build. */
export function registerParser(
  build: PluginBuilder,
  settings: Settings,
  addon: string,
  directives?: Directives,
) {
  const napiModule: unknown = require(Bun.resolveSync(addon, settings.cwd))
  if (!isBinding(napiModule))
    throw new SolidError('binding', 'Expected a Solid compiler addon with configure().')
  const external = napiModule.configure(
    settings.sourceRoots,
    settings.cwd,
    settings.generate,
    settings.hydratable,
    settings.dev,
  )
  build.onBeforeParse({ filter: jsx, namespace: 'file' }, { napiModule, external, symbol: 'solid_compile' })
  if (!directives) return undefined
  const read = capture(napiModule, external)
  const selected = new Map<string, Source>()
  build.onEnd((result) => {
    if (!result.success) return
    for (const input of read()) {
      const file = selected.get(input.path)
      if (!file) throw new SolidError('check', 'The native parser compiled an unselected input.')
      selected.delete(input.path)
      directives.observe?.(file, input.source)
      if (input.functions) directives.record(file, input.source, { functions: input.functions })
    }
    if (selected.size)
      throw new SolidError(
        'check',
        'The native parser missed a selected component.',
        selected.values().next().value?.filename,
      )
  })
  return (file: Source) => {
    selected.set(file.path, file)
  }
}
