# Build one application for rendering and reservations

[Overview](../README.md) · [Development](development.md) · [Server functions](server-functions.md) · [Deployment](executables.md)

Run `bun install --frozen-lockfile` and `bun run example:full` in the checkout. Open `/seats` directly in the first tab. Visit `/` in a second tab and follow Seats. Both should show two available seats, one through a server-rendered deep link and the other through client navigation. The host binds to loopback. Pass `PORT=0` for an available port, and stop with `Ctrl+C`.

| Action | First tab | Second tab | `GET /api/count` |
| --- | --- | --- | --- |
| Open the event in both | 2 left | 2 left | `2` |
| Submit in the first | 1 left, last checked 1 | 1 left, last checked 2 | `1` |
| Submit in the second | 0 left, last checked 1 | 0 left, last checked 0 | `0` |
| Reload the first | 0 left, last checked 0 | 0 left, last checked 0 | `0` |

The live value drives the disabled state. The other number records a route query. Their disagreement after someone else's reservation illustrates two different ways data moves. The [inventory](../example/src/inventory.ts) belongs to one running server application. Restarting the example or activating a new code revision creates a new store.

## Coordinate the entries

The [build options](../example/options.ts) and [host](../example/full.ts) run from `example/`. For a separate project, follow [installation](getting-started.md#prepare-an-empty-example-directory) and install `@solidjs/router@2.0.1` for this example. The router is an optional peer. A project with a single component can omit `pages`, `packages`, and `conditions`.

```ts
import { buildApplication, loadApplication } from "@earthlings/solid-bun-plugin/application"
import { serveApplication } from "@earthlings/solid-bun-plugin/server"

const build = await buildApplication({
  client: "./src/full-client.tsx",
  server: "./src/full-server.tsx",
  pages: "./src/pages",
  packages: ["@solidjs/router"],
  conditions: ["solid"],
})

const app = await loadApplication(build)
const server = serveApplication(app, { port: 3000 })
console.log(server.url.href)
```

The client entry [hydrates](../example/src/full-client.tsx) the shared [Office](../example/src/full.tsx) component into `#root`. The [server entry](../example/src/full-server.tsx) default-exports a `ServerApplication`. Its `render(request)` returns the matching Solid view. Use JSX for dynamic text so Solid escapes it. The server shell owns the document and bootstrap. The host calls `start()` once if supplied and awaits it before returning the application. Use `await server.stop(true)` when disposing a test listener.

```text
                   One set of route imports
                         │            │
                         ▼            │
Browser entry ──▶ Bun.build           │
                   │    │             │
                   │    └─▶ client IDs and declaring files ───┐
                   └──────▶ public bytes and asset graph ─────┤
                                      │                       │
Server entry ─────────────────────────┴───────────────▶ Bun.build
                                                         │
                                                   private module
                                                         │
                                          load and verify registrations
                                                         │
                                    ┌────────────────────┴─────────────┐
                                    ▼                                  ▼
                               render page                       run operation
                                    └────────────────┬─────────────────┘
                                                     ▼
                                              one inventory
```

The [coordinator](../src/pair.ts) fixes the target for each pass and adds the requested export conditions. Both use `hydratable: true`. It compares selected script contents seen by both passes and rejects a changed shared input. It also checks the declaring source, file, name, and ID of every server function. Separate builds of the server renderer and handler could instantiate two copies of a module-level store. Building the server entry and registration imports together lets Bun resolve both references to one instance.

The build returns `client` and `server` outputs, a sorted function `manifest`, an `assets` description, and the private `entry`. Only load a trusted entry. Use `loadApplication` for one application in a fresh process and [`ApplicationHost`](development.md#replace-a-running-application) for replacements.

## Declare pages once

The pages directory is relative to the working directory. Keep it inside `sourceRoots`, which defaults to `["./src"]`. The [discovery plugin](../src/discovery.ts) scans with `Bun.Glob` and replaces the `@earthlings/solid-bun-plugin/routes` import with a module exporting `pages`. It generates literal dynamic imports for each page and layout, along with static imports for optional configuration. Each component file default-exports its Solid component. A sidecar default-exports route options such as `preload`.

| Source relative to `pages` | Route or role |
| --- | --- |
| `index.tsx` | `/` |
| `seats.tsx` | `/seats` |
| `seats.route.ts` | Options for `seats.tsx`, evaluated in both builds |
| `events/_layout.tsx` | Wrap the matching event child through `props.children` |
| `events/[id].tsx` | `/events/:id`, available as `props.params.id` |
| `files/[...rest].jsx` | Terminal wildcard under `/files` |
| `_helpers.tsx` | Excluded from page discovery |

Two files claiming the same page, such as `events.tsx` and `events/index.tsx`, fail discovery. Sibling parameters such as `[id]` and `[slug]` also conflict. Put tests and ordinary component files outside the pages directory, or prefix internal files with an underscore.

```tsx
import { createRouter } from "@solidjs/router"
import { pages } from "@earthlings/solid-bun-plugin/routes"

export const Router = createRouter({ routes: pages })
```

On the server, `routerIntegration(Router)` supplies `match` through `Router.match(url)` and `functions.collectFlightData` through [Solid Router's collector](https://docs.solidjs.com/reference/solid-router/server/). Use that same instance in the rendered tree. This keeps direct requests and browser navigation in agreement without adding each new page to the HTTP route table.

## Map browser files to the document

Bun splits the browser build and reports its inputs and outputs in a [metafile](https://bun.com/docs/bundler#metafile). A route's source ID identifies a component, while the deployed URL includes a content hash. Using the source ID directly as a URL would ask Bun to serve an uncompiled file.

```text
src/pages/seats.tsx ──▶ lazy module ID ─────────┐
                                                ▼
Bun output graph ──▶ manifest ──▶ Solid SSR resolves the selected route
                       │                  │
                       │                  ├── stylesheet for the shell
                       │                  ├── stylesheet for seats
                       │                  └── module preload for the page
                       ▼
             /assets/<hashed file> ──▶ exact browser output bytes
```

[Asset conversion](../src/assets.ts) keeps static imports and associated CSS alongside their emitted files. The initial entry is marked `isEntry`. Solid walks its dependencies and the lazy components actually rendered. The home page needs only shell CSS. A direct request for Seats also needs its page CSS. The [browser checks](../browser/behavior.ts) inspect the computed style on both a direct load and a client navigation.

The host registers only emitted browser files under `/assets/`. It excludes separate source maps. An inline map travels inside the script itself. Keep `sourcemap` disabled for public builds unless you intend to distribute that content. The server bundle, source directory, raw metafile, and handler are private. Do not serve the build directory as a whole.

## Stream the document

The [server adapter](../src/server.ts) uses `createRequestEvent` and `provideRequestEvent` to scope request data across asynchronous work. It passes the signal and asset manifest to [`renderToStream`](https://docs.solidjs.com/reference/solid-web/rendering-ssr/render-to-stream/) and hands the resulting render directly to [`createSSRResponse`](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/web/src/server.ts#L7422-L7525). Awaiting the render itself would buffer the complete page.

```text
GET /seats ──▶ request scope ──▶ start rendering
                                       │
                       ┌───────────────┴────────────────┐
               early Location                    shell ready
                       │                                │
                 HTTP redirect                  commit headers
                                                        │
                                              HTML and fallback
                                                        │
                                      ┌─────────────────┴────────────┐
                                 data ready                     client leaves
                                      │                              │
                              stream final content          cancel rendering
```

After the shell, HTTP status and headers are committed. Solid can convey a late redirect to the browser in the remaining HTML. Consumers should propagate cancellation to any external work they own. The [stream test](../tests/application.test.ts) deliberately waits for the fallback before allowing the data to resolve. A buffered implementation cannot complete that exchange. The test also checks early and late redirects, independent response headers, and disposal on disconnect.

In the [browser test](../browser/behavior.ts), a script in the shell sees the waiting message and requests `/api/release`. Until that request arrives the renderer cannot finish the page. The browser then receives the concert details, hydrates the picker, and updates the original button after a click.

## Follow a reservation

The application registers a [read, form mutation, and live query](../example/src/data.ts) in code shared by the two graphs. The [route preload](../example/src/pages/seats.route.ts) reads the `available` query. On the server that declaration also grants the reference its read method. Importing the operation body alone can leave the browser sending `GET` to a dispatcher that only recognizes `POST`.

```text
Tab A                         Bun and Solid                           Tab B
  │                                │                                    │
  ├── POST book ──────────────────▶│                                    │
  │   form becomes busy            ├── admit, validate, and reserve      │
  │                                ├── notify live readers ────────────▶│
  │◀── live inventory ─────────────┤                                    │
  │                                ├── rerun the keyed route preload    │
  │◀── submission and query data ──┘                                    │
  │   form settles                                                      │
```

The [form](../example/src/pages/seats.tsx) posts multipart data. Its [operation](../example/src/operations.ts) accepts one seat and returns a response naming the invalidated key. The client router requests single-flight data and the server reruns the applicable preloads. In the [transport test](../browser/app.test.ts) a held POST keeps the form busy. The result contains `available[]`, and the trace shows one initial read and one POST. An additional read would expose a second round trip.

The live query subscribes independently. It starts with the current count and coalesces changes when the reader is slow. Returning the iterator releases the subscription. Bun disables the idle timeout only on the live transport route. Use an external event source and shared storage for multiple server processes.

## HTTP and application policy

| Request | Owner and result |
| --- | --- |
| `/assets/*` | Bun serves an exact public asset, or the host returns `404`. |
| `/api/*` | The application's `api` callback handles the original request. Without one the host returns `404`. |
| `/_server/*` | The application admits the request before Solid decodes and dispatches it. |
| Other `GET` and `HEAD` requests | Run `match` when present, then render a page or return `404`. |
| Other methods on a page | Return `405` with the allowed methods. |

An application with registered operations must supply `authorize`. Return `true` to continue, `false` for `403`, or a refusal `Response`. The example is a public loopback demo. Anyone who can reach it can reserve a seat. For real inventory, authenticate callers, check resource permissions inside each operation, validate inputs, and make the write atomic in the store. The same operations can run during SSR, where there is no incoming server-function HTTP call to intercept. See [Solid's security guidance](https://docs.solidjs.com/building-apps/server-functions/arguments-and-security/).
