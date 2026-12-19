# Server rendering and hydration

[Overview](../README.md) · [Build matrix](architecture.md#choose-the-artifact-first) · [Solid Router](solid-router.md) · [Hydration tests](plugin-testing.md#prove-node-reuse)

The [browser example](getting-started.md) starts with an empty root. Now give a reader a visible seat count before the client bundle arrives. The first click should update the button the server already sent. That requires two compilations of `SeatPicker.tsx` and one agreement about the initial state.

Run `bun run example:ssr` at the repository root. The [paired build](../example/ssr.ts) writes both bundles, imports the new server entry, and serves the browser artifact at `/hydrate.js`. View the page source to find the original button, then click it in the live page.

## Pair the builds

The example here uses one synchronous page. For asynchronous data, [stream a complete application](application.md#stream-the-document) with a request event and generated asset manifest. The [streaming test](../tests/application.test.ts) withholds the data until it observes the shell, then cancels a second request independently.

| Setting | HTML producer | Browser attaching to the HTML |
| --- | --- | --- |
| Entry | `src/server.tsx` | `src/hydrate.tsx` |
| Bun `target` | `"bun"` | `"browser"` |
| Runtime condition to verify | `node` branch of both runtime packages | `browser` branch of both runtime packages |
| Plugin options | `{ generate: "ssr", hydratable: true }` | `{ generate: "dom", hydratable: true }` |
| Output directory | `dist/server` | `dist/client` |
| Entry artifact with `[name].[ext]` naming | `server.js` | `hydrate.js` |
| Executing host | Bun process | Browser module script |

The example starts both `Bun.build` calls with `Promise.all` and creates one plugin instance per call. Both must succeed before the host starts. Keep the same component revision, starting data, and build identifier on both sides. Publishing new HTML alongside an older client artifact can create a failure that neither build reports.

## Assemble the response in the server entry

For a standalone page, combine the [server entry](../example/src/server.tsx) and [HTML shell](../example/src/page.ts) as shown here. The example shares the shell with [the router](solid-router.md). The host calls the exported function for each request.

```tsx
import { generateHydrationScript, isServer, renderToString } from "@solidjs/web"
import { SeatPicker } from "./SeatPicker"

export function seatPage() {
  if (!isServer) throw new Error("Expected the server renderer")

  const body = renderToString(() => <SeatPicker />, { renderId: "seats" })
  const bootstrap = generateHydrationScript()

  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Seats</title>${bootstrap}</head><body><main id="root">${body}</main><script type="module" src="/hydrate.js"></script></body></html>`,
    { headers: { "Content-Type": "text/html; charset=utf-8" } },
  )
}
```

[`renderToString`](https://docs.solidjs.com/reference/solid-web/rendering-ssr/render-to-string/) runs the component synchronously. The renderer emits the HTML for this request. The compiler has already decided which locations need hydration information. The [server bootstrap helper](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/web/src/server.ts#L6071-L6098) returns script markup for a host-owned document. Include it once, before the interactive markup. It initializes hydration bookkeeping. The separate application script starts the client tree.

This example interpolates only renderer-produced markup into a constant shell. Dynamic text belongs in JSX so the renderer can escape it. A deployment with a Content Security Policy must allow the intended bootstrap, using the application's nonce handling where required.

## Attach in the browser entry

Use the following `src/hydrate.tsx` in place of the empty-root entry. The [checked-in entry](../example/src/hydrate.tsx) shares its root check with the other browser examples. Serve the built module as JavaScript. Both entries render the same component inside the same root with the same `renderId`.

```tsx
import { hydrate, isServer } from "@solidjs/web"
import { SeatPicker } from "./SeatPicker"

const root = document.getElementById("root")
if (!root || isServer) throw new Error("Expected the browser seat root")

export const dispose = hydrate(() => <SeatPicker />, root, { renderId: "seats" })
```

[`hydrate`](https://docs.solidjs.com/reference/solid-web/rendering-ssr/hydrate/) returns a disposer. The host calls it when permanently removing this root. If there are multiple roots, pair each one with its own stable identifier on both sides. The HTML element's `id` locates the container. The render identifier scopes the renderer's bookkeeping.

## Observe the boundary

```text
Bun server                         Browser                        Solid client
    │                                 │                                │
    │◀──────── GET / ─────────────────┤                                │
    │── bootstrap + button HTML ─────▶│                                │
    │                                 │── parse and display button     │
    │◀──────── GET /hydrate.js ───────┤                                │
    │── client bundle ───────────────▶│── execute module ──────────────▶│
    │                                 │◀── claim button and bind reads ┤
    │                                 │── click ──────────────────────▶│
    │                                 │◀── update existing button ─────┤
```

Pause the client module request in a browser test. Save the button node before releasing the request. Once the client attaches, compare the node by identity and click it. A client that empties the root and draws a replacement can pass a screenshot comparison and a click test while failing the identity check.

The [browser suite](../browser/app.test.ts) also tests the opposite failure. The server renders two seats. The client is rebuilt with one seat and hydrates the original button. The first click takes the count to zero and disables the button. Even though the node survives, the browser has used a different starting value. Check the data and the first transition as well as identity.

| Observation | First place to look |
| --- | --- |
| No button in the HTTP response | Check that the host invoked `seatPage` and sent its response. Browser-only rendering can hide an empty server shell. |
| Button appears twice | Check that exactly one entry starts, and it uses `hydrate` on the server's container. |
| The first frame differs between server and client | Compare capacity, request URL, revision, and `renderId` before changing the compiler. |
| The original node remains but the click has no effect | Check bootstrap delivery, execution of `hydrate.js`, renderer selection, and whether both transforms were hydratable. |
| A second request inherits the first request's count | Look for signal creation at module scope. Build configuration can be shared. Per-request state belongs inside the rendered tree. |

## Decide which guarantees are needed

For static output, choose `generate: "ssr"` and `hydratable: false`, omit the client entry, and design controls that work without JavaScript or present the result as read-only. Rendering this particular button without a client would leave it inert.

For async data, a synchronous [string render](https://docs.solidjs.com/reference/solid-web/rendering-ssr/render-to-string/) can emit fallback content. A streaming host has separate responsibilities for delivering the shell, handling pending data, and ending or canceling a response. To demonstrate streaming, withhold the slow data and observe the shell at the HTTP client before releasing it. An API returning a stream alone leaves buffering untested.

A [runtime preload](runtime.md) can instead compile a server entry during direct execution. Registration inside an entry that statically imports its component may run too late. The two bundles above need no runtime compilation. To reserve a seat on the server after the page has hydrated, use a [server function](server-functions.md). That separate operation requires a client reference, a registration, and an HTTP handler.
