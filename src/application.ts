/** Build the browser first so the private server can import the same registrations and embed its public assets. */
import { resolve } from 'node:path'

import { moduleId, publicAssets } from './assets'
import { pageModules } from './discovery'
import { applicationHandler } from './entry'
import { buildPair, type ServerFunctionsBuild, type ServerFunctionsOptions } from './pair'
import type { ApplicationHandler, Assets } from './server'

/** Client and server source entries are relative to the application working directory. */
export interface ApplicationOptions extends Omit<ServerFunctionsOptions, 'hydratable'> {
  /** The module whose default export implements ServerApplication. */
  server: string
  /** Discover local route components and expose them to both builds through the routes import. */
  pages?: string
  /** Embed smaller Brotli and gzip representations. Defaults to true outside the development host. */
  precompress?: boolean
}

/** Deploy the single private entry. Its assets contain URLs and module relationships only. */
export interface ApplicationBuild extends ServerFunctionsBuild {
  /** The links and manifest passed to the SSR renderer. */
  assets: Assets
  /** The private module containing the handler, compiled server application, and public asset bytes. */
  entry: Bun.BuildArtifact
}

/** Compile a hydratable Solid application with code splitting and verified server-function registrations. */
export async function buildApplication(options: ApplicationOptions): Promise<ApplicationBuild> {
  return buildRevision(options)
}

/** Only the development host attaches a revision notification channel. */
export async function buildRevision(
  { server, pages, precompress, ...options }: ApplicationOptions,
  revision?: string,
): Promise<ApplicationBuild> {
  if (precompress !== undefined && typeof precompress !== 'boolean')
    throw new TypeError('Expected a boolean for precompress.')
  const production = revision === undefined
  const routes = pages ? pageModules(resolve(pages)) : undefined
  let assets: Assets | undefined
  const pair = await buildPair(
    { ...options, minify: options.minify ?? production, hydratable: true },
    {
      ...(revision && {
        banner: `if (!globalThis.__solidUpdates) {
      const events = globalThis.__solidUpdates = new EventSource('/_solid/updates')
      events.onmessage = e => { if(e.data !== ${JSON.stringify(revision)}) { events.close(); location.reload() } }
    }`,
      }),
      plugins: routes ? [routes] : [],
      async entry(client, ids) {
        const payload = await publicAssets(client, options.client, precompress ?? production)
        assets = payload.assets
        return `import app from ${JSON.stringify('./' + moduleId(server))}
        import {createHandler} from '@earthlings/solid-bun-plugin/server'
        const application=await createHandler(app,${JSON.stringify(assets)},${JSON.stringify(payload.files)},dispatch,${ids.length > 0})
        export {serveApplication} from '@earthlings/solid-bun-plugin/server'
        export default application`
      },
    },
  )
  const entry = pair.server.outputs.find((file) => file.kind === 'entry-point' && file.loader === 'js')
  if (!entry || !assets) throw new Error('Missing the private application entry.')
  return { ...pair, entry, assets }
}

/** Load a single application in a fresh process. Use the revision host when replacing it in place. */
export async function loadApplication(build: ApplicationBuild): Promise<ApplicationHandler> {
  const url = URL.createObjectURL(build.entry)
  try {
    return applicationHandler(await import(url))
  } finally {
    URL.revokeObjectURL(url)
  }
}
