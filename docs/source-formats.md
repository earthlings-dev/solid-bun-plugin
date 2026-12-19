# JSX, TSRX, and ReactiveScript

[Overview](../README.md) · [Internals](internals.md) · [Upstream testing](upstream-testing.md)

A file that produces a Solid component can still need a different loader. The useful question is what the compiler must know before it can return the module, and what the bundler must preserve afterward.

The base loader compiles `.jsx` and `.tsx` and checks selected scripts for [server directives](server-functions.md). Register the experimental [TSRX](../src/tsrx.ts) and [ReactiveScript](../src/reactivescript.ts) adapters separately when the application uses those languages. Both target `Bun.build` and support [composed JavaScript maps](source-maps.md). The [development host](hmr.md) exercises only the base loader.

| Input | Unit of compilation | Responsible compiler | What the adapter receives |
| --- | --- | --- | --- |
| `.jsx` | One file | `@solidjs/compiler` | Lowered module text and an optional map |
| `.tsx` | One file | `@solidjs/compiler` | Lowered module text that may retain TypeScript, plus an optional map |
| `.tsrx` | One file with a separate syntax frontend | `@solidjs/compiler` | Lowered module, map, extracted CSS, and scope metadata |
| `.rx` | Program reachable from an entry | `@reactivescript/compiler` | JSON with code and a line map per module and a shared stylesheet, diagnostics, or a compiler error |

## Choose the loaders for a build

This example assumes `src/client.tsx` imports components written in all three syntaxes, including the program entry `src/picker.rx`. Omit adapters the application does not use. The base plugin and TSRX share `SolidOptions`. Leave `refresh` off for these builds. ReactiveScript takes `generate`, optional `hydratable`, and a nonempty `entries` array. Resolve entry paths from the working directory where you call the factory.

```ts
import { solid } from "@earthlings/solid-bun-plugin"
import { tsrx } from "@earthlings/solid-bun-plugin/tsrx"
import { reactiveScript } from "@earthlings/solid-bun-plugin/reactivescript"

await Bun.build({
  entrypoints: ["./src/client.tsx"],
  outdir: "./dist",
  target: "browser",
  plugins: [
    solid({ generate: "dom" }),
    tsrx({ generate: "dom" }),
    reactiveScript({ generate: "dom", entries: ["./src/picker.rx"] }),
  ],
})
```

TSRX uses the existing compiler. For ReactiveScript in a separate application, install the optional compiler peer and the runtime that executes the program. Use the same Solid runtime versions as the [seat picker](getting-started.md).

```sh
bun add --dev --exact @reactivescript/compiler@0.3.1
bun add --exact @reactivescript/runtime@0.3.1 @solidjs/signals@2.0.5
```

Serve the emitted CSS as well as the JavaScript. For a single entry, look for the `.css` output in `result.outputs` and include a stylesheet link in the page when it exists. The [browser suite](../browser/formats.ts) uses the file extension to select the artifact. In the reference Bun build, the artifact's `loader` can still name the entry's source language.

## TSRX needs a stylesheet path

Solid's [experimental TSRX frontend](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/compiler/README.md#tsrx-experimental) selects its syntax using the filename. Renaming the input to a synthetic `.tsx` file before calling `transform` would bypass that choice.

Consider an availability label in `SeatStatus.tsrx`. This is an illustrative input to the TSRX compiler.

```text
export function SeatStatus(props: { left: number }) @{
  <>
    <style>.availability { font-weight: bold }</style>
    <span class="availability">{props.left} left</span>
  </>
}
```

The [style fixtures](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/compiler/__tests__/tsrx-style-parity.test.js) check that the transform associates the element with a scope and emits a related selector. The style block can disappear from the returned code. Sending only `result.code` to Bun could therefore display a functioning but unstyled label.

```text
SeatStatus.tsrx
      │
      ▼
Solid transform
      ├── code + map ───────────▶ scoped class on the element ──┐
      └── css + scope metadata ─▶ matching CSS selector ────────┤
                                                                ▼
                                                        styled label
```

The [style adapter](../src/styles.ts) adds a CSS import to a module with a nonempty sheet. It assigns each sheet a build-local identifier, resolves the import in the `solid-tsrx` namespace, and returns the CSS with the source directory as `resolveDir`. Two files named `SeatStatus.tsrx` can contribute different styles. For a relative asset such as `url("./seat.svg")`, inspect the input in Bun's build metadata. Bun can inline an SVG without writing a separate image. A browser bundle and its SSR partner must agree on the generated class.

The shared browser check compares the label's computed weight with an unrelated element using the same authored class. A style-only edit and a rebuild change the component's weight from `700` to `900`. The unrelated element stays at `400`. The [bundle test](../tests/formats.test.ts) removes the last style block and checks that a fresh build emits no stylesheet. An emitted CSS file alone cannot establish that the browser applied it.

## ReactiveScript needs the program

A ReactiveScript equation describes a relationship the language checker must enforce. A small component could express the seat calculation this way.

```text
export default component SeatPicker() {
  source reserved := 0
  left = 2 - reserved
  <button disabled={left === 0} onClick={() => { reserved := reserved + 1 }}>Reserve · {left} left</button>
}
```

Changing the handler to write `left := left - 1` tries to assign to a derived equation. The [ReactiveScript checker](https://github.com/solidjs/reactivescript/blob/eb31e297a9047b6f3a251814348b392f413ce1e9/spec/08-constraints.md) should reject the write. A loader that translated tokens straight to JavaScript could erase the very constraint the author chose the language for.

An entry exports a function that expects the [ReactiveScript runtime](https://github.com/solidjs/reactivescript/blob/eb31e297a9047b6f3a251814348b392f413ce1e9/runtime/README.md). To mount `picker.rx` by itself, use a JavaScript entry like this one and supply an empty `<main id="root"></main>`. Passing ordinary component props to `main` would leave the program without its owner and module helpers.

```js
import { createApp } from "@reactivescript/runtime"
import main from "./picker.rx"

const root = document.getElementById("root")
if (!root) throw new Error("Missing #root")
const app = createApp({ root })
const dispose = app.mount(main(app))
```

Call `dispose()` when removing the mounted tree. On the Bun server, [the program test](../tests/formats.test.ts) creates a fresh server application and calls `app.stream(main(app), sink)`. It reads the completed HTML. This checks server output without making a claim about incremental HTTP delivery.

### Entry and dependency have different jobs

The [shop example](https://github.com/solidjs/reactivescript/blob/eb31e297a9047b6f3a251814348b392f413ce1e9/examples/shop/main.rx) makes the difference observable. One entry imports catalog data, cart behavior, and UI components. The following diagram shows its direct imports. Dependencies can also import one another.

```text
main.rx ──┬──▶ catalog.rx
          ├──▶ cart.rx
          └──▶ ui.rx

absolute entry + renderer + SPA check mode
                   │
                   ▼
    app(entry, target, moduleName, spa)
                   │ JSON text
                   ▼
             decode result
              /    │    \
   diagnostics   error   entry + modules + CSS
       │           │        │
       ▼           ▼        ├──▶ serve matching module for each import
 report rules   fail build  └──▶ deliver styles under one ownership rule
```

The [binding](https://github.com/solidjs/reactivescript/blob/eb31e297a9047b6f3a251814348b392f413ce1e9/compiler/index.d.ts) takes a local absolute entry path, a target, a renderer module name, and a client-only checking flag. Resolve that path at the point of use. Keep stored examples and reports relative to the project.

1. Start from a declared `.rx` application entry. Pass `"dom"` or `"ssr"` and `"@solidjs/web"`. The `spa` flag selects client-only checker rules. In this revision [the emitter chooses hydration separately](https://github.com/solidjs/reactivescript/blob/eb31e297a9047b6f3a251814348b392f413ce1e9/compiler/src/emit.rs#L1836-L1855).
2. Decode the returned string. Preserve the file, code, rule, and available range on each diagnostic. Distinguish an operational `error` from rejected source. Require the expected entry and module in a success result.
3. Serve dependencies from that program's module table. Their output already went through Solid's renderer transform. Compiling each dependency as an independent application changes its role. Running the JSX compiler again can corrupt the result.
4. Keep ordinary JavaScript imports in Bun's graph. The [reference adapter](https://github.com/solidjs/reactivescript/blob/eb31e297a9047b6f3a251814348b392f413ce1e9/compiler/vite.mjs) tags dependencies with `?rx-dep`. Here the entry loader passes its [checked program](../src/program.ts) to `onResolve` through `pluginData`. A program-specific `suffix` gives shared dependencies distinct module identities in one build. The next `onLoad` reads the exact module from that program. Missing members fail the build.
5. Start a fresh build after a dependency changes. The adapter recompiles each imported entry with the new contents. An ordinary `.rx` request outside the declared entries passes to the next loader. No global cache or most-recently-compiled program participates in selection.

### Check which result owns the CSS

Two upstream revisions illustrate why the lockfile and actual result shape matter.

| Compiler source | Shape to inspect | CSS ownership |
| --- | --- | --- |
| [Published `0.3.1` source](https://github.com/solidjs/reactivescript/blob/eb31e297a9047b6f3a251814348b392f413ce1e9/compiler/src/app.rs) | Program `css` and per-module `code` and `map` | Link the program stylesheet once from the entry. |
| [Later source change](https://github.com/solidjs/reactivescript/commit/3f26009ae22c1b7e12be8ce48699eddcb4f8c8bd) | Program `css` plus a `css` field on each module | The newer adapter links each module's own styles. Linking the program sheet too would duplicate rules. |

The later source still carries the same package version in its manifest. A checked-out source tree and a released archive can therefore disagree. Record the revision or archive identity as well as the version. Distinguish missing CSS metadata from a correctly emitted empty stylesheet.

The adapter targets the released program-wide CSS contract and links one sheet per entry in the `solid-rx` namespace. The stylesheet's resolution base is the program entry directory. Use entry-relative asset references.

The [shared browser test](../browser/formats.ts) also pairs an SSR program with a hydrating browser build. It sets `hydratable: true` for both, includes `generateHydrationScript()` before the server markup, and calls `app.mount(main(app), true)` on the client. The original button survives, its scoped style applies, and two clicks disable it. Serve the HTML as UTF-8 so the browser decodes the label correctly before hydration. Language-specific hot updates remain unverified. See [upstream tests](upstream-testing.md#reactivescript) for checks to repeat when the compiler changes.
