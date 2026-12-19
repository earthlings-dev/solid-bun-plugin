import { generateHydrationScript, isServer, type JSX, renderToString } from '@solidjs/web'

/** Keep the bootstrap ahead of the markup and the client module after the mount point. */
export function page(view: () => JSX.Element) {
  if (!isServer) throw new Error('Expected the server renderer.')
  const body = renderToString(view, { renderId: 'seats' })
  const bootstrap = generateHydrationScript()
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Seats</title>${bootstrap}</head><body><main id="root">${body}</main><script type="module" src="/hydrate.js"></script></body></html>`,
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } },
  )
}
