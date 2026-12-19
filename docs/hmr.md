# Watch mode and hot module replacement

[Overview](../README.md) · [Architecture](architecture.md) · [Testing updates](plugin-testing.md#test-an-edit-through-the-host)

The [seat picker example](getting-started.md) builds on startup. Its server returns finished files. Editing a component does not invoke another build. To evaluate a development integration, identify which process sees an edit and how the browser learns about the new code.

## Choose the host

| Host | Trigger | Observable effect | What remains to prove |
| --- | --- | --- | --- |
| One `Bun.build` call | Application calls the build API | A build result with artifacts or diagnostics | Another edit needs another build and delivery. |
| [Runtime `--watch`](https://bun.com/docs/runtime/watch-mode) | A watched runtime import changes | Bun restarts the process. | Files read inside a compiler hook may have a different dependency graph. The browser still needs an update. |
| Runtime `--hot` | Bun reloads changed server modules | Server code can change within a running process. | Browser modules and Solid component state have a separate lifetime. |
| [Bun HTML development server](https://bun.com/docs/bundler/fullstack) | The server observes an edit in its frontend graph | The development bundle can be updated and delivered to connected clients. | Verify which loader ran, whether the page reloaded, and which state survived. |

Run `bun run dev` in the checkout and open the printed URL. Edit the label in `example/src/SeatPicker.tsx` after reserving a seat. The [Chromium test](../browser/app.test.ts) observes a new document and a fresh counter after this edit. The `dev` compiler flag controls output. Bun's HTML development server owns the watcher. The plugin has no state-preserving refresh pass.

## Make the development server own the graph

Compare [`index.html`](../example/index.html) with [`dev.html`](../example/dev.html). The development page points to the original client entry so the frontend bundler can see its imports.

```diff
-<script type="module" src="/client.js"></script>
+<script type="module" src="./src/client.tsx"></script>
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

export default solid({ generate: "dom", dev: true })
```

Use this sequence to trace an edit to the imported `seats.ts`. The example has no accepting boundary for the component.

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

Solid has a separate [`transformRefresh` pass](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/compiler/types.d.ts) and a [development refresh runtime](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/solid/src/refresh/index.ts#L481-L506). The latter's ESM path passes a callback to the hot API and can request invalidation when a replacement is missing or incompatible. An API with a similar `accept` method is insufficient evidence that those paths work in Bun.

Before enabling a refresh path, exercise a compatible component edit, an incompatible export change, a failed edit followed by a repair, and teardown. Make the fallback observable. If the host cannot safely invalidate a partially applied patch, keep the component outside the accepting boundary and verify the host's reload behavior.

A mounted root owns its disposer. When a host explicitly replaces that root, call the disposer once before leaving the old tree behind. Verify a single click after several updates produces exactly one reservation. Emitted cleanup code, a handler called in isolation, and a real browser update provide different evidence.
