/** Keep the first failure and its cause together until Bun takes over reporting. */
import type { PluginMessages } from 'bun'

/** Failure before Bun links or executes the resulting module. */
export class SolidError extends Error {
  /** The operation that failed. */
  readonly phase: 'setup' | 'binding' | 'read' | 'transform' | 'check'

  /** Portable source identity when a file caused the failure. */
  readonly file: string | undefined

  /** Preserve the original exception for callers outside the bundler. */
  constructor(phase: SolidError['phase'], message: string, file?: string, cause?: unknown) {
    super(`[solid:${phase}] ${file ? file + ' ' : ''}${message}`, { cause })
    this.name = 'SolidError'
    this.phase = phase
    this.file = file
  }
}

/** Extract the diagnostic without serializing native stacks or local read paths. */
export function detail(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

/** Identify the failing native package before any application code runs. */
export function bindingError(name: string, version: string, cause: unknown): SolidError {
  return new SolidError(
    'binding',
    `Cannot load ${name}@${version} on ${process.platform}-${process.arch}. ${detail(cause)}`,
    undefined,
    cause,
  )
}

/** Bindings can return a diagnostic frame without structured coordinates. Keep the frame intact. */
export function report(error: unknown): PluginMessages {
  if (!(error instanceof SolidError)) throw error
  return { errors: [{ text: error.message, location: error.file ? { file: error.file } : null }] }
}
