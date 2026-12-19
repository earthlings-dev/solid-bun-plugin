# Watch mode and hot module replacement

[Overview](../README.md) · [Architecture](architecture.md) · [Testing updates](plugin-testing.md#test-an-edit-through-the-host)

The [seat picker example](getting-started.md) builds on startup. Its server returns finished files. Editing a component does not invoke another build. To evaluate a development integration, identify which process sees an edit and how the browser learns about the new code.

## Choose the host

| Host | Trigger | Observable effect | What remains to prove |
| --- | --- | --- | --- |
| One `Bun.build` call | Application calls the build API | A build result with artifacts or diagnostics | Another edit needs another build and delivery. |
| [Runtime `--watch`](https://bun.com/docs/runtime/watch-mode) | A watched runtime import changes | Bun restarts the process. | Test an [imported TSX edit](runtime.md#observe-a-dependency-edit) independently of the entry. |
| Runtime `--hot` | A watched import changes | Bun reevaluates server code in the same process. | Globals persist. Browser updates have a separate lifetime. |
| [`dev:full`](development.md) | A watched source or page membership changes | Rebuild both graphs, activate a valid revision, and reload the document. | Failed builds must leave the last good revision reachable. |
| [Bun Bake](development.md#let-bake-select-the-page) | Bake updates its route graph | Render and hydrate the selected page with its layouts. | Observe the browser reload separately from the new HTML. |
| [Bun HTML development server](https://bun.com/docs/bundler/fullstack) | The server observes an edit in its frontend graph | The development bundle can be updated and delivered to connected clients. | Verify which loader ran, whether the page reloaded, and which state survived. |

Run `bun run dev` in the checkout and open the printed URL. Type `Alex` in the note field and reserve a seat. Change `Reserve` to `Book` in [`SeatPicker.tsx`](../example/src/SeatPicker.tsx). Expect `Book · 2 left` and the existing note. The [development entry](../example/src/development.tsx) keeps the note in a separate component and displays its signal in an `output` element. This lets you see that the signal survived even if the browser would restore an input's text by itself.

Undo the edit, stop the server, and repeat with `bun run dev:reload`. This command leaves refresh disabled. The [Chromium control](../browser/app.test.ts) observes a new document and a fresh counter. Bun's HTML development server owns the watcher in both cases.

## Inspect a reactive update

Run `bun run dev:tools`. Open the browser console, run `window.__SOLID_DIAGNOSTICS__.begin()`, reserve a seat, and run `window.__SOLID_DIAGNOSTICS__.end()`. Look in `attribution.reruns` for the change to `remaining`. A capture also contains `diagnostics`, `records`, cost tables, and feedback. End one session before starting another. To inspect a live capture, call `window.__SOLID_DIAGNOSTICS__.costs()` before `end()`.

The [inspection entry](../example/src/inspect.ts) installs `@solidjs/diagnostics/browser` and enables `@solidjs/web/performance-tracks` before importing the application. In Chromium, start a recording in the Performance panel, make another reservation, and inspect the Solid tracks. Other engines can read the underlying User Timing measures. The page releases the tracks and ends any open capture when the host disposes the module.

| Capability | Bun development example | Solid Vite comparison |
| --- | --- | --- |
| Names and locations | The HTML loader calls `transformSourceNames` on selected local scripts that reference Solid. JSX supplies component and binding labels. | The [official plugin](https://github.com/solidjs/solid-vite-plugin#optionsdiagnostics) applies its development naming passes. |
| Capture and attribution | Use the in-page bridge on `dev:tools`. The example exposes no diagnostic HTTP endpoint. | The tooling test enables `diagnostics`, which also provides Vite's development endpoint. |
| Performance tracks | The inspection entry enables rich User Timing events. | The tooling test enables `performanceTracks`. |
| Normal edit measurements | Use `dev` with refresh and no inspection entry. | The comparison disables both injected observers during HMR measurements. |

The [comparison test](../browser/compare.test.ts) sends a diagnostic through the application's own signals instance, observes a real click, checks the attribution data, and requires a performance measure with developer tools metadata. It also checks that the production graph has no diagnostics bridge. The Bun naming pass leaves composed maps, package files, other frontends, and production builds alone. Keep diagnostic captures local because they can include application values and source locations.

## Make the development server own the graph

Compare [`index.html`](../example/index.html) with [`dev.html`](../example/dev.html). The development page points to the original client entry so the frontend bundler can see its imports.

```diff
-<script type="module" src="/client.js"></script>
+<script type="module" src="./src/development.tsx"></script>
```

The [development host](../example/dev.ts) imports its HTML as a module. Returning `Bun.file("./index.html")` directly, as the static example does, hands the browser the unprocessed document.

```ts
import page from "./dev.html"

const server = Bun.serve({
  hostname: "127.0.0.1",
  development: true,
  routes: { "/": page },
})
console.log(server.url.href)
```

Register the client transform in the host's [static plugin configuration](https://bun.com/docs/bundler/fullstack#plugins) in `bunfig.toml`. The named module must default-export a plugin object with `name` and `setup`. A module that only exports a factory function needs a small host adapter to create the object.

```toml
[serve.static]
plugins = ["./solid-client.ts"]
```

The example runs from `example/` so Bun reads [its configuration](../example/bunfig.toml). The [client adapter](../example/solid-client.ts) creates the object separately from the server's runtime entry. A plugin in another `Bun.build` call will not register itself with this server.

```ts
import { solid } from "@earthlings/solid-bun-plugin"

export default solid({ generate: "dom", dev: true, refresh: true })
```

The checkout passes `--refresh` to `dev.ts` to choose the setting. For a dedicated development configuration, the explicit value above suffices. Keep `refresh` off in production. It requires DOM output and `dev: true`. The plugin rejects refresh in ordinary `Bun.build` calls, in the runtime loader, and under `NODE_ENV=production`. The compiler's `dev` flag alone only changes development output. The HTML host must also resolve the development exports of `solid-js`, `solid-js/refresh`, and `@solidjs/web`.

Use this sequence to trace an edit to the imported `seats.ts`. The reload control has no accepting boundary for the component.

```text
Save src/seats.ts
        │
        ▼
Host notices change ──missing dependency edge──▶ no rebuild
        │
        ▼
Rebuild affected graph ──error──▶ surface diagnostic and await correction
        │ success
        ▼
Deliver revision to browser ──disconnected──▶ old page remains visible
        │
        ├── no accepting boundary ──▶ full page load ──▶ new root
        │
        └── accepting boundary ─────▶ run update ──────▶ inspect live state
```

The change to `seats.ts` does not need a fresh JSX transform if only the imported number changed. The browser still needs to evaluate the new value and create a new picker to observe different *initial* state. The development test changes just this file to start at three seats and waits for the new count on the page. A retained component can legitimately keep its current signal.

## Distinguish a reload from a replacement

Start at capacity two and click once. Change the visible label from `Reserve` to `Book` without changing the initial value. Observe a document navigation separately from the text.

| What the browser shows | What to inspect | Interpretation |
| --- | --- | --- |
| `Book · 2 left` and a new document | A new navigation and fresh application root | A full reload delivered the change. |
| `Book · 2 left` in the same document | A new button or component owner | A remount may have reset local state. |
| `Book · 1 left` in the same document | Check the next click, sibling state, and disposal of the old owner. | Evidence of preservation for this edit only. |
| `Reserve · 1 left` | Check server diagnostics, delivered revision, and browser errors. | The edit has not reached the visible component. |

Instrument a sibling outside the edited component when investigating refresh. Preserving the parent, preserving the local signal, and preserving the actual DOM node are three different claims.

## Why accepting every module is risky

[Bun's browser HMR API](https://bun.com/docs/bundler/hot-reloading) documents direct `import.meta.hot.accept`, `dispose`, and `data` usage. It also documents limitations on `invalidate`. Registering an empty accept callback can stop propagation while leaving the old component on screen.

Solid's [`transformRefresh` pass](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/compiler/types.d.ts#L232-L278) runs before JSX lowering. It can still see component declarations, dependencies, render calls, and document shells. It emits a registry and calls into the [Solid refresh runtime](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/solid/src/refresh/index.ts#L481-L506). Solid names its `import.meta.hot` output mode `bundler: "vite"`. This development-only setting selects syntax without loading Vite. [Bun requires direct method calls](https://github.com/oven-sh/bun/blob/a04efd85d90501b674357b8fa00df0e345e52187/src/runtime/bake/hmr-module.ts#L241-L255).

The [adapter](../src/refresh.ts) uses `Bun.Transpiler`'s `define` option to bind `import.meta.hot` expressions to a module-local object. It then adds the direct calls that Bun recognizes. This order keeps the adapter's own calls out of the substitution. The adapter supports Solid's `data`, `dispose`, `accept`, and `invalidate` operations. Keep hand-written HMR logic in separate modules. The substitution applies to expressions throughout the selected module.

```text
Old module disposed ──▶ mark acceptance pending
                                 │
                   evaluate replacement
                                 │
          ┌──────────────────────┴─────────────────────┐
          ▼                                            ▼
  Solid registers a callback                  registration disappeared
          │                                            │
          ▼                                            │
  Bun calls the old callback                            │
          │                                            │
  Solid waits for hydration                            │
          │                                            │
  compare registries ─── incompatible ────────────────▶ reload
          │
          ▼
  update affected owners, keep unrelated state
```

Solid emits an empty acceptance call before registering its callback. The adapter waits for the callback to establish a boundary. Bun retains module data across the edit. The old callback checks whether the new module registered, so removing the last component cannot silently leave the old UI running. Solid can also request invalidation when a component disappears from a registry. The adapter reloads the document because [Bun's native invalidation operation](https://github.com/oven-sh/bun/blob/a04efd85d90501b674357b8fa00df0e345e52187/src/runtime/bake/hmr-module.ts#L310-L314) is unavailable.

The [component comparison](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/solid/src/refresh/index.ts#L247-L284) belongs to Solid. A changed signature or dependency can remount a subtree. Reinterpreting an old numeric signal as a new object would be unsafe. Keep state that must survive a picker remount in a stable ancestor or sibling.

## Recover after an error

Change `onClick` to `on:click`, observe the diagnostic, and restore `onClick` with a different label. The overlay should disappear and the next click should decrement once. A repair can involve a reload. Check compiler output first if no updated module arrives. The plugin retries the JSX pass on the original text after a refresh failure to recover authored error positions. Supplying just a filename to the HTML host can corrupt its [location decoder](https://github.com/oven-sh/bun/blob/a04efd85d90501b674357b8fa00df0e345e52187/src/runtime/bake/client/error-serialization.ts#L68-L83), which reads line zero as an absent location.

A mounted root owns its disposer. When a host explicitly replaces that root, call the disposer once before leaving the old tree behind. Verify a single click after several updates produces exactly one reservation. Emitted cleanup code, a handler called in isolation, and a real browser update provide different evidence.
