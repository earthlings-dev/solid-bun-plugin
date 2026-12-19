# Run Solid source directly in Bun

[Overview](../README.md) · [Build a server bundle](ssr.md) · [Loader selection](internals.md#select-a-file)

Run `bun run example:runtime` in the checkout. The command installs a loader for this process, executes the [TSX entry](../example/src/print.tsx), prints `<button type="button">Reserve · 2 left</button>`, and exits. There is no server bundle to build or serve. This works for an HTML generator or a test that needs the server renderer.

## Register before imports

With the [local package and Solid dependencies](getting-started.md#prepare-an-empty-example-directory) available, create `preload.ts` at the application root.

```ts
import { registerSolid } from "@earthlings/solid-bun-plugin/runtime"

registerSolid({ generate: "ssr" })
```

Create `src/print.tsx` next to the [seat picker](getting-started.md).

```tsx
import { renderToString } from "@solidjs/web"
import { SeatPicker } from "./SeatPicker"

console.log(renderToString(() => <SeatPicker />))
```

Run `bun --preload ./preload.ts src/print.tsx`. To apply the same preload to ordinary runs or only to tests, choose the appropriate section of [`bunfig.toml`](https://bun.com/docs/runtime/bunfig#preload).

| Scope | Configuration | Command |
| --- | --- | --- |
| One process | Command-line preload above | `bun --preload ./preload.ts src/print.tsx` |
| Ordinary runs | Top-level `preload = ["./preload.ts"]` | `bun run src/print.tsx` |
| Tests | `preload = ["./preload.ts"]` inside `[test]` | `bun test` |

Choose one registration path for a given process. Importing the package alone leaves Bun's loader unchanged. A static import can resolve before the entry body executes. Calling `registerSolid` on the first line of that body cannot reliably intercept the entry or its imports.

```text
Start Bun
  └─▶ evaluate preload
        └─▶ check renderer and register Bun.plugin
              └─▶ import print.tsx
                    ├─▶ compile matching TSX with Solid's SSR transform
                    ├─▶ follow SeatPicker.tsx and its imports
                    └─▶ renderToString ──▶ HTML on stdout
```

## Understand the lifetime

The [runtime adapter](../src/runtime.ts) supplies the file namespace for Bun's path-only runtime requests. It uses the same roots, exact package names, compiler options, and transformation logic as the build plugin. The [runtime builder](https://github.com/oven-sh/bun/blob/a04efd85d90501b674357b8fa00df0e345e52187/src/jsc/bindings/BunPlugin.cpp#L393-L430) lacks the build configuration a bundler plugin reads. The runtime returns an import failure directly, while a bundler can collect several diagnostics.

| Observation | Meaning and action |
| --- | --- |
| A second registration throws | Bun keeps hooks for the lifetime of the runtime. Use one preload and combine source roots in its options. Restart to change renderers. |
| Another loader handles a file first | Bun runs hooks in registration order. Narrow overlapping filters. The Solid hook delegates files it does not own. |
| An edited component still has its old value | Re-importing a module can reuse the existing instance. Restart the process to test a fresh import. |
| A DOM request reports the server renderer | The normal Bun conditions select server exports. Browser-oriented tests also need browser export conditions and a DOM installed before registration. |
| A server directive fails | Direct execution has no paired browser graph. Use [server functions](server-functions.md) to build callable references. |

## Observe a dependency edit

Run `bun run dev:watch`. Edit only the label in [SeatPicker.tsx](../example/src/SeatPicker.tsx) and observe a second line of HTML. Undo that edit, stop with `Ctrl+C`, and repeat with `bun run dev:hot`. The commands enter `example/` before starting Bun. Replaying a relative `--cwd example` on process restart can resolve that path twice and fail with `ENOENT`.

```text
print.tsx ──imports──▶ SeatPicker.tsx ──imports──▶ seats.ts
   │                       │                         │
entry watch        plugin returns TS           ordinary loader
                           │                         │
                   import(path + "?url")             │
                           └──────▶ Bun watcher ◀────┘
```

Bun [transpiles the plugin's contents as a virtual module](https://github.com/oven-sh/bun/blob/a04efd85d90501b674357b8fa00df0e345e52187/src/jsc/bindings/ModuleLoader.cpp#L1475-L1487). The [ordinary watcher](https://github.com/oven-sh/bun/blob/a04efd85d90501b674357b8fa00df0e345e52187/src/runtime/jsc_hooks.rs#L2774-L2821) can miss the file behind those contents. Watching the entry and `seats.ts` alone leaves the old label on screen until an unrelated edit triggers a render. Under the two runtime flags the plugin also asks Bun's URL loader to resolve each selected component before compilation. The suffix keeps that request separate from executable JSX. The extra import stays out of builds and ordinary runs.

The [fresh-process tests](../tests/runtime.test.ts) edit the component twice in each mode without touching its dependencies. They also check module identity, compiler errors, incompatible renderers, and earlier and later loaders. A soft reload keeps process globals. Restart when changing preload configuration. For integrated server functions use [revision replacement](development.md#replace-a-running-application) so removed registrations disappear.

## Run a component in a DOM test

In a consumer project install `bun add -d --exact happy-dom@21.0.4`. Create `dom-preload.ts` with the same import as above and call `registerSolid({ generate: "dom" })`. In `bunfig.toml` configure the test environment and preload together.

```toml
[test]
environment = "happy-dom"
preload = ["./dom-preload.ts"]
```

Run `bun --conditions=browser test`. The condition selects Solid's browser exports, and the environment makes `document` available before registration. [Bun's DOM testing guide](https://bun.com/docs/test/dom) explains project and per-file environments. The regression mounts the picker, clicks once, flushes reactive work, verifies one seat remains, and disposes the root. The [browser suites](plugin-testing.md#run-both-browser-engines) exercise separate renderer processes. A WebView cannot supply globals to the Bun preload.
