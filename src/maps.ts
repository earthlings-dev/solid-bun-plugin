/** Carry a single compiler input through Bun's linker. Never serialize a native binding's local paths. */
import { basename } from 'node:path'

import type { BuildConfig } from 'bun'

import { SolidError } from './diagnostics'
import type { Source } from './selection'

/** Both options must be active for Bun to consume an input map. */
export function mapsEnabled(config: BuildConfig): boolean {
  return !!(config.inputSourcemaps && config.sourcemap && config.sourcemap !== 'none')
}

/** Append the inline map after generated imports so Bun can find the last sourceMappingURL. */
export function withMap(code: string, map: string | null | undefined, file: Source): string {
  if (!map) throw new SolidError('transform', 'Missing compiler source map.', file.filename)
  let payload: unknown
  try {
    payload = JSON.parse(map)
  } catch (cause) {
    throw new SolidError('transform', 'Invalid compiler source map.', file.filename, cause)
  }
  if (
    !payload ||
    typeof payload !== 'object' ||
    !('sources' in payload) ||
    !Array.isArray(payload.sources) ||
    payload.sources.length !== 1 ||
    !('sourcesContent' in payload) ||
    !Array.isArray(payload.sourcesContent) ||
    payload.sourcesContent.length !== 1 ||
    typeof payload.sourcesContent[0] !== 'string' ||
    !('mappings' in payload) ||
    typeof payload.mappings !== 'string' ||
    !('version' in payload) ||
    payload.version !== 3
  )
    throw new SolidError(
      'transform',
      'Expected a single-source v3 compiler map with the original text.',
      file.filename,
    )
  // The module directory is already Bun's base. ReactiveScript also includes a local file field.
  const portable = {
    version: 3,
    sources: [basename(file.path)],
    sourcesContent: payload.sourcesContent,
    names: 'names' in payload ? payload.names : [],
    mappings: payload.mappings,
  }
  const data = Buffer.from(JSON.stringify(portable)).toString('base64')
  return `${code}\n//# sourceMappingURL=data:application/json;base64,${data}`
}
