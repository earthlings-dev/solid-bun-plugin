/**
 * The private server entry shares application state between SSR and server functions.
 * Bun serves emitted public bytes. Solid commits each page's headers when the shell is ready.
 */
import {
  type AssetManifest,
  createRequestEvent,
  createSSRResponse,
  HydrationScript,
  type JSX,
  renderToStream,
  ssr,
} from '@solidjs/web'
import type {
  HandleServerFunctionOptions,
  handleServerFunctionRequest,
} from '@solidjs/web/server-functions/server'
import { provideRequestEvent } from '@solidjs/web/storage'

/** A browser entry and its generated URL dependencies. All URLs are public. */
export interface Assets {
  /** Initial browser modules, in execution order. */
  scripts: string[]
  /** Extra styles from a host such as Bake. Solid resolves build styles through manifest. */
  styles: string[]
  /** Additional module links to preload before hydrating. */
  preloads: string[]
  /** Final filenames, static imports, and CSS keyed by source module and public URL. */
  manifest: AssetManifest
}

/** The server entry's default export. The host initializes it before admitting traffic. */
export interface ServerApplication {
  /** Return the same view that the browser hydrates in #root. */
  render(request: Request): JSX.Element
  /** Return false to send a real 404 before streaming. */
  match?(url: string): boolean
  /** Handle application API requests under /api/. */
  api?(request: Request): Response | Promise<Response>
  /** Admit a function request or return a refusal. Required whenever the build exposes functions. */
  authorize?(request: Request): boolean | Response | Promise<boolean | Response>
  /** Solid transport options, including router data collection. */
  functions?: HandleServerFunctionOptions
  /** Initialize the application before admitting any traffic. Throw to reject the candidate. */
  start?(): void | Promise<void>
}

/** A private application loaded from a coordinated server bundle. */
export interface ApplicationHandler {
  /** Handle a complete incoming request, including requests from a revision host. */
  fetch(this: void, request: Request): Promise<Response>
  /** Native Bun routes for direct hosting. Install them together with the fetch fallback. */
  routes: Record<string, Response | ((request: Request) => Promise<Response>)>
}

type PublicFile = { url: string; type: string; data: string }

/** Render a document using Solid's own bootstrap, header lifecycle, and cancellation path. */
export function streamPage(
  request: Request,
  view: () => JSX.Element,
  assets: Assets,
  params?: Record<string, string | string[]>,
) {
  const data = params ? ` data-params="${Bun.escapeHTML(JSON.stringify(params))}"` : ''
  const event = createRequestEvent(request)
  const links = (files: string[], rel: string) =>
    files.map((url) => `<link rel="${rel}" href="${Bun.escapeHTML(url)}">`).join('')
  const modules = assets.scripts
    .map((url) => `<script type="module" src="${Bun.escapeHTML(url)}"></script>`)
    .join('')
  return provideRequestEvent(event, () =>
    createSSRResponse(
      renderToStream(
        () => [
          ssr(
            `<!doctype html><html lang="en"><head><meta charset="utf-8">${links(assets.styles, 'stylesheet')}${links(assets.preloads, 'modulepreload')}`,
          ),
          HydrationScript({}),
          ssr(`</head><body><main id="root"${data}>`),
          view(),
          ssr(`</main>${modules}</body></html>`),
        ],
        { signal: request.signal, manifest: assets.manifest },
      ),
      event,
    ),
  )
}

/** Mount only the assets selected by the browser build. Keep the private bundle off the public route table. */
export async function createHandler(
  app: ServerApplication,
  assets: Assets,
  files: PublicFile[],
  dispatch: typeof handleServerFunctionRequest,
  requiresAdmission: boolean,
): Promise<ApplicationHandler> {
  if (typeof app?.render !== 'function')
    throw new TypeError('The server entry must export a render function on its default object.')
  if (requiresAdmission && typeof app.authorize !== 'function')
    throw new TypeError('Provide authorize before exposing server functions.')
  await app.start?.()
  const missing = () => new Response(null, { status: 404 })
  const routes: ApplicationHandler['routes'] = {}
  Object.setPrototypeOf(routes, null)
  for (const { url, type, data } of files) {
    routes[url] = new Response(Uint8Array.fromBase64(data), {
      headers: { 'Content-Type': type, 'Cache-Control': 'public, max-age=31536000, immutable' },
    })
  }
  async function functions(request: Request) {
    if (!requiresAdmission) return missing()
    const admission = await app.authorize?.(request)
    if (admission instanceof Response) return admission
    if (admission !== true) return new Response(null, { status: 403 })
    return dispatch(request, app.functions)
  }
  async function api(request: Request) {
    return app.api?.(request) ?? missing()
  }
  async function page(request: Request) {
    if (!['GET', 'HEAD'].includes(request.method))
      return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } })
    if (app.match && !app.match(request.url)) return missing()
    return streamPage(request, () => app.render(request), assets)
  }
  routes['/_server/*'] = functions
  routes['/api/*'] = api
  routes['/assets/*'] = () => Promise.resolve(missing())
  return {
    routes,
    async fetch(request) {
      const path = new URL(request.url).pathname
      const file = routes[path]
      if (file instanceof Response) return file.clone()
      if (path.startsWith('/assets/')) return missing()
      if (path.startsWith('/_server/')) return functions(request)
      if (path.startsWith('/api/')) return api(request)
      return page(request)
    },
  }
}

/** Start a Bun listener for an initialized handler. The caller owns server.stop(). */
export function serveApplication(
  application: ApplicationHandler,
  options: { hostname?: string; port?: number } = {},
) {
  return Bun.serve({
    hostname: options.hostname ?? '127.0.0.1',
    port: options.port ?? 3000,
    development: false,
    routes: {
      ...application.routes,
      '/_server/live/*': (request, server) => {
        server.timeout(request, 0)
        return application.fetch(request)
      },
    },
    fetch: application.fetch,
  })
}
