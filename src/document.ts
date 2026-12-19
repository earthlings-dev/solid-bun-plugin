import { type AssetManifest, HydrationScript, type JSX, renderToStream, ssr } from '@solidjs/web'

/** The host supplies escaped tags and commits the response when Solid releases the shell. */
export function renderDocument(
  request: Request,
  view: () => JSX.Element,
  manifest: AssetManifest,
  modules: string,
  links = '',
  data = '',
) {
  return renderToStream(
    () => [
      ssr(`<!doctype html><html lang="en"><head><meta charset="utf-8">${links}`),
      HydrationScript({}),
      ssr(`</head><body><main id="root"${data}>`),
      view(),
      ssr(`</main>${modules}</body></html>`),
    ],
    { signal: request.signal, manifest },
  )
}
