/** Lower original source once. Bun retains the file's import graph and removes residual TypeScript. */
import { basename } from 'node:path'

import type { transformDirectives, TransformDirectivesResult } from '@solidjs/compiler'

import { dependencies } from '../package.json'
import { bindingError, detail, report, SolidError } from './diagnostics'
import { withMap } from './maps'
import type { Settings } from './options'
import { adaptRefresh } from './refresh'
import { type FileRequest, jsx, ordinary, scripts, select, type Source } from './selection'
import type { LinkStyle } from './styles'

/** Defer the native binding until the first owned file needs it. */
async function compiler() {
  try {
    return await import('@solidjs/compiler')
  } catch (cause) {
    throw bindingError('@solidjs/compiler', dependencies['@solidjs/compiler'], cause)
  }
}

/** The two builds share a manifest. Ordinary compilation has no authority to expose a function. */
export interface Directives {
  /** Reject different versions of a shared input before the build returns either artifact. */
  observe?(file: Source, source: string): void
  /** Associate an input with Solid's wire IDs before either bundle leaves the build. */
  record(file: Source, source: string, result: Pick<TransformDirectivesResult, 'functions'>): void
}

/** Optional stages belong to a single build. Runtime imports have no bundler options. */
interface Stages {
  /** The parser hook reads local JSX and reports the bytes it compiled when the build ends. */
  native?: (file: Source) => void
  /** Register the physical input with the runtime before parsing, even when the edit has errors. */
  track?: (path: string) => Promise<void>
  /** The HTML overlay needs a complete location or no structured location at all. */
  html?: boolean
  /** Only ordinary builds can compose compiler input maps. */
  maps?: boolean
  /** A separate frontend supplies scoped styles for TSRX. */
  styles?: { filter: RegExp; link: LinkStyle }
  /** Only a paired build can register server functions. */
  directives?: Directives
}

/** Keep I/O errors separate from syntax errors. Empty source and empty compiled modules are valid. */
async function read(file: Source) {
  try {
    return await Bun.file(file.path).text()
  } catch (cause) {
    throw new SolidError('read', detail(cause).replaceAll(file.path, file.filename), file.filename, cause)
  }
}

/** Solid decodes escapes when parsing string literals. Only its parser can confirm a directive. */
function mayHaveDirective(source: string) {
  return source.includes('use server') || source.includes('\\')
}

/** Keep this decision ahead of JSX lowering so server-only imports disappear before Bun links them. */
function applyDirective(
  parse: typeof transformDirectives,
  file: Source,
  source: string,
  generate: Settings['generate'],
  policy: Directives | 'outside' | undefined,
): string | undefined {
  const result = parse(source, {
    filename: file.filename,
    root: '.',
    mode: generate === 'dom' ? 'client' : 'server',
  })
  if (!result.valid) return
  if (policy === 'outside')
    throw new SolidError(
      'check',
      'A server directive is outside the selected source roots and packages. Select its owner before publishing the client.',
      file.filename,
    )
  if (!policy)
    throw new SolidError(
      'check',
      'The "use server" directive requires buildServerFunctions(). Use a selected JS, TS, JSX, or TSX module and build both targets together.',
      file.filename,
    )
  policy.record(file, source, result)
  return result.code
}

/** Identify files that must be checked for directives even when another loader handles the script. */
async function inputFor(
  request: FileRequest,
  settings: Settings,
  { styles, directives, track, native }: Stages,
) {
  const selected = await select(request, settings, styles?.filter ?? scripts)
  if (native && selected && !selected.package && jsx.test(selected.path)) {
    // Bun can skip onBeforeParse when onLoad supplies the contents.
    native(selected)
    return
  }
  // A paired browser build must never silently send an unselected directive module to Bun.
  if (
    !selected &&
    !(directives && settings.generate === 'dom' && ordinary(request) && scripts.test(request.path))
  )
    return
  const file = selected ?? { path: request.path, filename: basename(request.path) }
  if (track && jsx.test(file.path)) await track(file.path)
  const source = await read(file)
  if (selected) directives?.observe?.(selected, source)
  const loader = file.path.endsWith('.jsx') || file.path.endsWith('.js') ? 'js' : 'ts'
  return { file, source, selected, loader } as const
}

type Binding = Awaited<ReturnType<typeof compiler>>

/** Compile the selected component after removing the private bodies of client references. */
function lowerComponent(
  binding: Binding,
  file: Source,
  source: string,
  loader: 'js' | 'ts',
  settings: Settings,
  { styles, maps }: Stages,
  transformed?: string,
) {
  const { generate, hydratable, dev } = settings
  const { transform, transformDirectives, transformRefresh } = binding
  let contents = transformed ?? source
  if (settings.refresh) {
    contents = transformRefresh(contents, {
      filename: file.filename,
      // Solid calls its import.meta.hot output mode 'vite'. Bun supplies the hot object.
      bundler: 'vite',
      importSource: 'solid-js/refresh',
    }).code
  }
  // A map back to the original directive module could put private source inside a public proxy.
  const sourceMap = !!maps && transformed === undefined
  const { code, css, map } = transform(contents, {
    filename: file.filename,
    generate,
    hydratable,
    dev,
    sourceMap,
    moduleName: '@solidjs/web',
  })
  if (typeof code !== 'string') throw new TypeError('The Solid compiler returned no module text.')
  contents = code
  if (settings.refresh) contents = adaptRefresh(contents, loader)
  if (styles) {
    // The directive parser only accepts JavaScript and TypeScript. Check TSRX after its frontend.
    if (mayHaveDirective(contents)) applyDirective(transformDirectives, file, contents, generate, undefined)
    if (typeof css !== 'string') throw new Error('Missing TSRX stylesheet output.')
    if (css) contents = styles.link(file.path, contents, css)
  }
  if (sourceMap) contents = withMap(contents, map, file)
  return { contents, loader } as const
}

/** Label local primitives before refresh adds declarations. Mapped JSX needs the original source. */
function labelPrimitives(settings: Settings, stages: Stages, selected: Source | undefined, source: string) {
  return (
    settings.dev &&
    stages.html &&
    !stages.maps &&
    !stages.styles &&
    selected &&
    !selected.package &&
    (source.includes('solid-js') || source.includes('@solidjs/signals'))
  )
}

/** Prefer authored coordinates if refresh inserted declarations before a failing JSX expression. */
function transformFailure(
  binding: Binding,
  file: Source,
  source: string,
  settings: Settings,
  cause: unknown,
): never {
  if (cause instanceof SolidError) throw cause
  if (settings.refresh) {
    try {
      const { generate, hydratable, dev } = settings
      binding.transform(source, { filename: file.filename, generate, hydratable, dev })
    } catch (authored) {
      throw new SolidError('transform', detail(authored), file.filename, authored)
    }
  }
  throw new SolidError('transform', detail(cause), file.filename, cause)
}

/** Return undefined for unclaimed imports. Runtime errors must reject the import directly. */
export async function compile(request: FileRequest, settings: Settings, stages: Stages = {}) {
  const input = await inputFor(request, settings, stages)
  if (!input) return
  const { file, source, selected, loader } = input
  const { directives, styles } = stages
  const lower = !!selected && (!!styles || jsx.test(file.path))
  const checkDirective = !styles && mayHaveDirective(source)
  const original = selected && directives?.observe ? ({ contents: source, loader } as const) : undefined
  const label = labelPrimitives(settings, stages, selected, source)
  if (!lower && !checkDirective && !label) return original
  const binding = await compiler()
  try {
    const transformed = checkDirective
      ? applyDirective(
          binding.transformDirectives,
          file,
          source,
          settings.generate,
          selected ? directives : 'outside',
        )
      : undefined
    const named =
      label && transformed === undefined
        ? binding.transformSourceNames(source, { filename: file.filename, root: '.' }).code
        : transformed
    if (!lower) return named === undefined ? original : ({ contents: named, loader } as const)
    return lowerComponent(binding, file, source, loader, settings, stages, named)
  } catch (cause) {
    transformFailure(binding, file, source, settings, cause)
  }
}

/** Select the input language before reading. Once selected, an error must stop the loader chain. */
export async function load(request: FileRequest, settings: Settings, stages?: Stages) {
  try {
    return await compile(request, settings, stages)
  } catch (error) {
    return report(error, stages?.html)
  }
}
