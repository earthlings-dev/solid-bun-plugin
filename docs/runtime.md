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

The [fresh-process tests](../tests/runtime.test.ts) cover direct SSR, test preloads, module identity, rejection of an incompatible renderer, compiler errors, and earlier and later loaders. The DOM provider case remains unverified. Use the [Chromium suite](plugin-testing.md) for tested native DOM behavior. Browser refresh belongs to the [HTML host](hmr.md).
