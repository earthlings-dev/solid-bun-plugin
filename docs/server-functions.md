# Call a server function from the browser

[Overview](../README.md) · [Server rendering](ssr.md) · [Source maps](source-maps.md) · [Tests](plugin-testing.md)

The ordinary seat picker counts down independently in each tab. Run `bun run example:functions` and open the printed URL in two tabs. Reserve once in the first tab and once in the second. Expect `1 left` and then `0 left`. A third click reports `Reservation failed`. Reloading a tab leaves the server inventory intact. Restarting this example resets it.

The [booking page](../example/src/booking.tsx) imports [`reserveSeats`](../example/src/reservations.ts) and awaits its result. The [inventory](../example/src/inventory.ts) lives in the server process. The browser receives a callable reference. This example demonstrates an HTTP operation, independent of whether the initial page came from [SSR](ssr.md).

**Use the paired build before depending on `"use server"`.** A directive alone cannot protect a file. The default `solid` and runtime loaders reject recognized directives in selected ordinary scripts. They do not control files claimed by another loader, excluded folders, raw text imports, or arbitrary file extensions. Never distribute the private bundle, its maps, or the build directory as a whole.

## Make the function boundary explicit

A module-level directive gives the client only server-function exports. Prefer this form when the module imports private dependencies. Keep the data store in a separate module without the directive. Exporting an operation from a directive module makes it a candidate for remote invocation even if no visible button uses it.

```ts
// src/reservations.ts
"use server"

import { reserve } from "./inventory"

export function reserveSeats(count: number) {
  if (!Number.isSafeInteger(count) || count < 1) {
    return Promise.resolve(new Response("Invalid seat count.", { status: 400 }))
  }
  return Promise.resolve(reserve(count))
}
```

A function-level directive can instead sit inside a function body in a mixed module. It can use its arguments, its own locals, globals, and module bindings. A captured local from an enclosing component cannot travel with the reference. Pass the necessary input as an argument and validate it on the server. Keep shared module initialization safe in both environments. The handler imports each participating module during startup, so move calls such as `render(..., document.body)` to a browser-only entry.

| Source shape | Browser result | Server result |
| --- | --- | --- |
| `"use server"` on a module | Reference exports rebuilt by Solid | Register the exported operations and retain their dependencies. |
| `"use server"` inside a function | A proxy in place of the extracted operation | Register the extracted body. Other top-level statements can execute on both sides. |
| A string value or comment containing those words | Ordinary application code | No server registration follows from the string. |
| A function that captures component-local state | Compilation fails | Pass an explicit argument or use a server-owned lookup. |

[Solid's experimental directive pass](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/compiler/README.md#server-function-directives-experimental) owns directive parsing, capture validation, and reference generation. The paired build supports ordinary `.js`, `.ts`, `.jsx`, and `.tsx` modules. Keep operations out of TSRX and ReactiveScript files.

## Build both halves together

From the application directory, build a single browser entry. Use `sourceRoots` and `packages` to select its source as in the [base plugin](internals.md#select-a-file). Optional `hydratable` applies to component compilation. Optional `minify` and `sourcemap` apply to both bundles. The standalone dispatcher defaults to unminified output. The [example host](../example/functions.ts) opts into minification. Set [`nativeAddon`](native.md#use-the-parser-in-a-coordinated-build) to compile eligible JSX on Bun's parser threads. For built-in asset serving and compression, use [`buildApplication`](application.md#serve-precompressed-assets).

```ts
import { buildServerFunctions } from "@earthlings/solid-bun-plugin/server-functions"

const { client, server, manifest } = await buildServerFunctions({
  client: "./src/booking.tsx",
  sourceRoots: ["./src"],
})

const script = client.outputs.find(file => file.kind === "entry-point")
const handler = server.outputs.find(file => file.kind === "entry-point")
if (!script || !handler) throw new Error("Expected a client entry and a handler.")

const path = "./dist/handler.js"
await Bun.write(path, handler)
const { default: dispatch } = await import(path)
console.log(manifest.map(({ file, name }) => [file, name]))
```

The result includes both complete Bun build outputs. The example needs only the two JavaScript entries. Applications with assets must also deploy the associated outputs to their respective destinations. Import the fresh server artifact in a new process when deploying a new pair. Reusing an already imported path can retain the previous registry.

```text
Browser entry
    │
    ▼
Client pass ───────────────────────────────────────▶ script with proxies
    │ file + function metadata                                │
    ▼                                                         │ click
Sorted manifest                                               ▼
    │                                                POST /_server/data/<id>
    ▼                                                         │
Generated private entry                                       │
    │ import each declaring module                            │
    ▼                                                         │
Server pass ──▶ compare source and IDs ──▶ handler             │
                                             │                │
                       application admits request ◀───────────┘
                                             │
                                             ▼
                        Solid dispatches by ID in request scope
                                             │
                                  validate and reserve
                                             │
                             response ───────┴──▶ update output
```

The [build coordinator](../src/pair.ts) uses the same portable filename for both passes. Files with the same basename in different directories can therefore declare equally named functions. The manifest lists `file`, `name`, `id`, and `exports` for each reference. An ID is an address. Possessing one grants no rights.

Use `conditions: ["solid"]` together with `packages: ["@solidjs/router"]` to compile router source. The pair selects the browser and server runtime conditions itself. For a query whose `GET` declaration lives in a route module, use the [integrated application](application.md) so the server also evaluates that module. A bare handler can register the function body and still miss its declared read method.

The browser graph supplies the list of declaring modules, so this pair builds in sequence. The server entry needs no manual registration imports. The build rejects duplicate IDs, a changed declaring source, extra registrations, and missing references. Importing the resulting handler awaits registration and checks each expected ID against the runtime registry. A failed pair returns no deployable result. Inspect `AggregateError.errors` for the target's build messages.

## Mount the handler deliberately

The package never starts a listener or selects a route for the application. The example serves only `/` and `/client.js` as public resources and explicitly delegates `/_server/*` to the handler after checking a cookie. Solid's client uses that default prefix. The handler supplies [`provideRequestEvent`](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/web/storage/src/index.ts) for request-local state and passes options to [`handleServerFunctionRequest`](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/web/server-functions/src/server.ts#L4416-L4438). Solid owns argument decoding, origin protection, dispatch, and response encoding.

The demo issues the same admission cookie to anyone who opens the local page. It demonstrates where to refuse a request. It provides no user identity or per-record permissions. For a real application, authenticate the caller, authorize each operation against its target, validate the inputs, and keep same-origin protection enabled. Use a persistent store with appropriate concurrency controls for real inventory. Read Solid's [arguments and security guidance](https://docs.solidjs.com/building-apps/server-functions/arguments-and-security/).

| Symptom | First check |
| --- | --- |
| A selected directive fails during a standalone build | Use the paired entry point. The ordinary loader cannot produce the matching registry. |
| A paired build reports an unselected directive | Select the module's root or package. The paired client checks ordinary script imports outside selection to prevent accidental publication. |
| A server import fails on `document` | Move the mount call or browser-only side effect out of the declaring module. |
| `403` | Check caller admission and the origin. The browser test exercises each rejection separately. |
| `404` for a known operation | Check the route prefix and whether the server imported the handler from the same build as the client. |
| `400` for a negative count | The example rejected caller input before changing inventory. Inspect the decoded response through Solid's client. |

[Artifact tests](../tests/directives.test.ts) check both directive forms, IDs for same-named operations, rejected captures, private imports, and map contents in minified and unminified builds. The [Chromium test](../browser/app.test.ts) exercises actual browser proxies, denial, invalid arguments, successful reservations, and exhaustion. Audit the shipped client artifacts for your own dependencies too. A shared import, a side-effect import, or a source map can reveal information even if a particular function body was removed.
