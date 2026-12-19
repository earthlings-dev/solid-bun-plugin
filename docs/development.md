# Choose a development host

[Overview](../README.md) · [Component HMR](hmr.md) · [Runtime preload](runtime.md) · [Full-stack example](application.md)

The right host depends on the smallest unit that can change safely. Start the command at the checkout root and stop with `Ctrl+C`. Use an available port when running several examples.

| Command | What observes an edit | Expected lifetime |
| --- | --- | --- |
| `bun run dev` | Bun's HTML server and Solid refresh | The note survives a compatible picker edit. The picker itself can remount. |
| `bun run dev:reload` | Bun's HTML server | A new document replaces the old one. |
| `bun run dev:watch` | Bun runtime file watches | A fresh process prints the updated server HTML. |
| `bun run dev:hot` | Bun runtime module reload | Code reevaluates with the existing globals. |
| `bun run dev:full` | A recursive watcher over application inputs | A successful server replacement reloads open pages. The demo inventory restarts. |
| `bun run example:bake` | Bun Bake's framework router | Bun rebuilds the selected component page and can reload its browser document. |

## Replace a running application

The development host defaults to readable bundles and skips precompression during edits. Explicit [application options](application.md#serve-precompressed-assets) override these choices. Compare [the cost of a full build and an incremental edit](performance.md#measure-a-component-edit) separately.

Run `bun run dev:full` and open `/`. Create `example/src/pages/offers.tsx` with this component.

```tsx
export default function Offers() {
  return <h1>Special offers</h1>
}
```

After the next activation, visit `/offers` directly. Change the heading while the page is open. Return home, rename the file to `deals.tsx`, and try both URLs. Only `/deals` should match. Remove the page and check that its URL returns `404`. A malformed edit should produce a terminal diagnostic while the last usable version continues serving requests.

Bun's [`import.meta.glob`](https://bun.com/docs/runtime/module-resolution#import-meta-glob) expands a set of imports during transpilation. Creating a matching file alone can leave the old set in place. [`develop`](../src/development.ts) watches source roots and the pages directory recursively, including directory changes, and rescans with `Bun.Glob`. Changes arriving during a build schedule another pass. The server uses one listener. Each successful build has an ID, and the development client reloads when the server advertises a different one. Reloading avoids pairing old browser code with new function declarations.

```ts
import { develop } from "@earthlings/solid-bun-plugin/development"
import { options } from "./options"

await using app = await develop(options, 0)
console.log(app.url.href)
await new Promise<void>(resolve => process.once("SIGINT", resolve))
```

The [checkout entry](../example/dev-full.ts) also listens for `SIGTERM`. Keep application inputs inside watched roots. A dependency that a compiler reads from an unrelated directory cannot be inferred from the page filenames.

## Why isolate the server registry

[Bun.ModuleGraph](https://bun.com/docs/runtime/module-graph) gives each graph its own modules. Several pieces of Solid's function implementation use [registered symbols on `globalThis`](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/web/server-functions/src/server.ts#L1207-L1239). Loading a candidate against the same symbol table could overwrite an existing function before the new application's startup finishes.

[ApplicationHost](../src/revisions.ts) gives bundled code a separate `globalThis` binding through the graph's `globals` option. It reads ordinary platform globals from the host, keeps symbol properties local, and checks the registration table for builds with functions. The object isolates this bundled runtime's registrations. It cannot sandbox untrusted code. Plugins, native addons, external services, and references to shared objects can still have process-wide effects.

```text
Current A accepts requests ──────────────────────────────┐
              │                                          │
         build B ─── failure ────────────────────────────┤ keep A
              │                                          │
         load graph B ── startup failure ── dispose B ───┘
              │
        activate B ───────────────────────▶ new requests use B
              │
        retire A ──▶ signal live streams to end
              │
        finish or cancel remaining response bodies
              │
        dispose graph A ──▶ drained resolves
```

For an existing listener, install `host.fetch` once and replace the application as builds become available.

```ts
import { ApplicationHost } from "@earthlings/solid-bun-plugin/revisions"
import { buildApplication } from "@earthlings/solid-bun-plugin/application"
import { options } from "./options"

await using host = new ApplicationHost()
await host.replace(await buildApplication(options))
using server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: host.fetch })

const replacement = await host.replace(await buildApplication(options))
await replacement.drained
console.log(server.url.href, replacement.revision)
```

This example exits after the second activation. The host returns `503` before startup or after closing admission. A concurrent replacement rejects while the first is initializing. The host runs the request and body reads in the owning graph. Returning a `Response` from the handler leaves that work in flight. Consume or cancel its body. A stalled handler or an abandoned body can hold up graceful shutdown. The host does not forcibly discard outstanding operations, since disposing a graph can leave their promises pending indefinitely.

The [revision tests](../tests/application.test.ts) replace a function with another under the same ID, reject a failed initializer, remove a function, and hold a response across activation. They also retire a live inventory stream and close a host during candidate startup. Another case opens a real listener inside the old graph. It answers while a reader remains active and stops accepting connections after cancellation and drainage.

## Let Bake select the page

Run `bun run example:bake` with a Bun canary that supports `bun bake`. Open `/` and reserve a seat. Edit [the shared picker](../example/src/SeatPicker.tsx), observe the new label, and reserve again. Open `/events/42` to see a dynamic parameter inside the same layout.

```text
example/bake/
├── bake.config.ts             Register the framework plugin
└── app/pages/
    ├── _layout.tsx            Wrap the current page
    ├── index.tsx              Import the seat picker
    └── events/[id].tsx        Display the matched parameter
```

In [the configuration](../example/bake/bake.config.ts) the component roots include both the pages and the sibling example source directory. A project keeping all components under `app/pages` can use this smaller configuration.

```ts
import { solidBake } from "@earthlings/solid-bun-plugin/bake"

export default { plugins: [solidBake()] }
```

The canary's default component-page renderer uses React. [The framework plugin](../src/bake.ts) supplies distinct Solid server and client entry points with `clientPages: true`. It selects SSR or DOM per module using the `side` Bun supplies to the loader. The [server](../src/bake-server.ts) receives the page, layouts, parameters, and public asset URLs. It streams the document through the same response helper as the integrated application. The [browser](../src/bake-client.ts) loads the route from `bun:bake/client`, reads the escaped parameters from the root, and hydrates the [same layout order](../src/bake-view.ts).

Bake's framework interface is experimental and distinct from the stand-alone `Bun.FileSystemRouter` API. See [Bun's route contract](https://github.com/oven-sh/bun/blob/a04efd85d90501b674357b8fa00df0e345e52187/src/runtime/bake/bake.d.ts#L244-L315) and [framework tests](https://github.com/oven-sh/bun/blob/a04efd85d90501b674357b8fa00df0e345e52187/test/cli/bake/bake.test.ts#L1244-L1351). A missing `side` fails the build, since choosing the wrong renderer would produce unusable markup. Use the [coordinated build](application.md) for server functions and deployment. This Bake adapter compiles component pages and rejects server directives.
