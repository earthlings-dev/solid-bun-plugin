/** Compile stand-alone server functions without opening a listener or selecting a router. */
import { buildPair, type ServerFunctionsBuild, type ServerFunctionsOptions } from './pair'

export type { ServerFunctionsOptions, ServerFunctionsBuild, ServerFunctionEntry } from './pair'

/**
 * Compile both halves of Solid's "use server" protocol.
 * Use the returned server entry's default export behind the application's access checks.
 * @throws If either build fails, a wire ID collides, or a registration has no matching client reference.
 */
export async function buildServerFunctions(options: ServerFunctionsOptions): Promise<ServerFunctionsBuild> {
  return buildPair(options)
}
