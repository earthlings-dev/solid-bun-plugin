# Architecture

[Overview](../README.md) · [Design decisions](design-decisions.md) · [Internals](internals.md) · [Testing](plugin-testing.md)

A Solid component describes how to create or find nodes and keep their properties up to date. The plugin hands that part of compilation to Solid. Bun retains the application graph. The application chooses when and where to render it.

Use the [seat picker](getting-started.md) to follow each boundary. The same component can produce four different artifacts depending on the host and whether the page will hydrate.

## Choose the artifact first

| What will consume the result? | Bun target | Solid `generate` | `hydratable` | Application action |
| --- | --- | --- | --- | --- |
| Browser with an empty mount point | `"browser"` | `"dom"` | `false` | `render` creates a button. |
| Bun serving HTML for an interactive page | `"bun"` | `"ssr"` | `true` | `renderToString` serializes a button with the information the client needs to find it. |
| Browser receiving that HTML | `"browser"` | `"dom"` | `true` | `hydrate` attaches the component to the existing button. |
| Bun producing a static fragment | `"bun"` | `"ssr"` | `false` | The consumer displays HTML with no client attachment promised. |

The middle rows form a pair. The first and last rows can stand alone. Development diagnostics are a separate choice. Both a production site and a development server can need a hydratable pair.

## Follow a browser build

Start at `src/client.tsx`. Two imports cross the loader boundary in different ways. The local component still contains JSX. Its capacity comes from ordinary TypeScript.

```text
Source graph                File handling                        Bun
────────────                ─────────────                        ───
src/client.tsx ───────────▶ onLoad → Solid transform → ts ──┐
    │ imports                                               │
    ▼                                                       │
src/SeatPicker.tsx ───────▶ onLoad → Solid transform → ts ──┤
    │ imports                                               ├──▶ link
    ▼                                                       │      │
src/seats.ts ─────────────▶ built-in TypeScript loader ─────┤      │
                                                            │      ▼
solid-js and @solidjs/web ▶ browser exports ────────────────┘   client.js
```

Read the vertical source chain as dependency edges. Bun discovers those edges while parsing each returned module. The hook does not walk imports itself. The compiler can introduce new imports of renderer helpers, which enter the graph just like the application's explicit `render` import.

1. Bun calls the plugin's `setup` and registers a file loader. The loader receives a resolved module with a physical location.
2. The plugin checks whether the file belongs to this Solid compilation. For an owned `.tsx` file it reads the original text, including the JSX, and supplies the filename and rendering options to `transform`.
3. Solid lowers the JSX. It can preserve TypeScript syntax such as `createSignal<number>`. Passing `loader: "ts"` lets Bun finish that work.
4. Bun resolves `./seats` relative to `SeatPicker.tsx`. The plugin checks the selected TypeScript module for server directives and delegates ordinary TypeScript to Bun. The default loader supplies the value of `capacity`. Replacing it with an `import type` would remove the value needed to initialize the signal.
5. Bun links the graph into the client artifact. Only when the browser executes that artifact does `render` create the component and install its live event behavior.

A successful file transform establishes step 3. It cannot tell you that the application found the right runtime, loaded its bundle, or reacted to a click.

## From one signal to two updates

The text and disabled property depend on the same signal. Text changes at every decrement. The disabled property needs a different value only at the last seat.

```text
Real button click
       │
       ▼
setRemaining(n => Math.max(0, n - 1))
       │
       ▼
Solid applies the queued write
       │
       ├──▶ remaining()            ──▶ text inside the button
       │
       └──▶ remaining() === 0      ──▶ button.disabled
```

The [Solid component model](https://docs.solidjs.com/concepts/components-and-jsx/) explains why the component function can run once while both expressions keep updating. In Solid 2, [writes normally flush on a microtask](https://docs.solidjs.com/reference/solid-js/reactivity/flush/). Inspect the result after the update settles. A synchronous read immediately following the setter can still see the old value.

To distinguish a property update from replacing the whole tree, save a reference to the original button and compare it with the button after each click. The text alone would look correct in both implementations.

## Follow the runtime imports

The same package specifier can lead to different files. These are the production branches of the [core](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/solid/package.json) and [web](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/web/package.json) export maps at the reference revision.

| Import | Browser branch | Server branch under `node` |
| --- | --- | --- |
| `solid-js` | `dist/solid.js` | `dist/server.js` |
| `@solidjs/web` | `dist/web.js` | `dist/server.js` |

The owning packages differ even where the filenames coincide. Development conditions can select corresponding development builds. Keep the two packages on the same side of the boundary. Use `@solidjs/web`'s `isServer` export as an observable check in the **executing** graph. Inspect resolved inputs for the core package as well. A working web import alone does not identify which reactive core a component used.

The compiler option `generate` controls the emitted operations. [Bun's target and resolution conditions](https://bun.com/docs/bundler) select the packages that implement them. Setting one cannot correct a mistake in the other. For a dependency with its own `solid` condition, there is a third choice about which source files Bun loads. [Solid Router](solid-router.md) demonstrates all three.

## Follow a page across machines

```text
                         src/SeatPicker.tsx
                       /                    \
             SSR + hydratable          DOM + hydratable
                    │                         │
             Bun server bundle          Browser bundle
                    │                         │
         renderToString on request            │
                    │                         │
            HTML + bootstrap                  │
                    │                         │
                    ▼                         ▼
            Browser parses HTML ──────▶ hydrate the same tree
                                              │
                                              ▼
                                         live button
```

The server sends HTML and the bootstrap needed for hydration. The browser receives the client bundle through a separate request. A signal, setter closure, or live DOM node never crosses that boundary. Independent executions must agree on the starting capacity. See [Server rendering and hydration](ssr.md) for the difference between attaching and mounting again.

## What belongs where

| Responsibility | Owner | What crosses the boundary |
| --- | --- | --- |
| Decide which files opt into Solid | [Plugin selection](internals.md#select-a-file) | Skip, accept, or report an invalid request |
| Turn JSX into renderer operations | [Solid compiler](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/compiler/README.md) | Source text and options in, transformed module text out |
| Resolve imports and create artifacts | Bun bundler | ESM dependencies, loaders, and build outputs |
| Start the application and own its lifetime | Application entry | A mount point, render callback, and disposer |
| Track signals and update nodes | Solid core and web runtime | Reads, writes, scheduled work, and DOM effects |
| Deliver changes to a running page | [Development server](hmr.md) | A rebuild followed by a reload or a verified replacement |

## Choose a host

The point of registration determines when the compiler runs and who owns the result. The hosts converge on [selection](../src/selection.ts) and [compilation](../src/compile.ts). A browser script never needs the native compiler.

```text
Bun.build ────────────▶ components ───┐
HTML development host ▶ components ───┼──▶ select ──▶ compile ──▶ code + loader
Bun.plugin preload ───▶ runtime ──────┘                              │
                                                                    ├─▶ bundler links artifacts
                                                                    ├─▶ dev host delivers an edit
                                                                    └─▶ runtime executes a module
```

| Application need | Entry point | Lifetime and result |
| --- | --- | --- |
| Ship or debug a bundle | `solid` with `Bun.build` | One setup per build. The linker can consume [inline compiler maps](source-maps.md). |
| Edit an open page | `solid` in `[serve.static]` | The [development host](hmr.md) watches the graph. A refresh registry belongs to one live browser module. |
| Execute TSX directly | [`registerSolid`](runtime.md) | One explicit registration in a Bun runtime. Imports share the module cache. |
| Invoke a server operation | [`buildServerFunctions`](server-functions.md) | The client graph determines a private registration entry. The application mounts the resulting handler. |
| Serve an integrated application | [`buildApplication`](application.md) | One server graph shares state between the renderer and dispatcher. The client build supplies final URLs. |
| Replace a running application | [`develop` and `ApplicationHost`](development.md) | The host admits a new graph after startup, then drains the previous graph. |
| Let Bun discover pages and layouts | [`solidBake`](development.md#let-bake-select-the-page) | Bake supplies the module side and route metadata to the two Solid entries. |
| Package an executable | [`compileApplication`](executables.md) | The final executable contains the private module and its selected public assets. |
| Use parser threads for local components | [`solidNative` or `nativeAddon`](native.md) | The Rust hook receives separate settings per renderer. A paired build also collects source and directive metadata. |

A paired build uses the same component hooks twice. Its manifest connects the two targets. A preload has no second target, and a browser refresh has no authority to create a server route. Keeping these choices separate lets an application bring its own router, HTTP policy, and entry points.

The [production build](application.md#serve-precompressed-assets) minifies before it derives browser asset URLs and encodes the selected output bytes. The server chooses a representation for each request. A [native build](native.md#use-the-parser-in-a-coordinated-build) changes how the hook lowers local components. The same coordinator verifies both graphs before returning either artifact.
