# Plugin internals

[Overview](../README.md) · [Architecture](architecture.md) · [Design decisions](design-decisions.md) · [Plugin tests](plugin-testing.md)

The [public entry point](../src/index.ts) creates one `BunPlugin` per call. The [seat picker build](getting-started.md#connect-the-compiler-to-bun) uses the defaults for file selection. The [optional language adapters](source-formats.md) each have their own package entry.

## Factory

Import `solid` and the `SolidOptions` type from `@earthlings/solid-bun-plugin`. Each instance owns its rendering options. Server and client builds can run at the same time.

```ts
import type { BunPlugin } from "bun"

export interface SolidOptions {
  readonly generate: "dom" | "ssr"
  readonly hydratable?: boolean
  readonly dev?: boolean
  readonly sourceRoots?: readonly string[]
  readonly packages?: readonly string[]
}

export declare function solid(options: SolidOptions): BunPlugin
```

| Option | If omitted | Meaning |
| --- | --- | --- |
| `generate` | Required | `"dom"` emits code for browser nodes. `"ssr"` emits code that a server renderer consumes. |
| `hydratable` | `false` | Enable hydration on this side of a paired build. Set it on both sides when reusing server markup. |
| `dev` | `false` | Request Solid compiler diagnostics and development output. The application still controls runtime conditions, minification, and the development server. |
| `sourceRoots` | `["./src"]` | Directories containing application JSX. Resolve relative entries from the working directory at factory creation. An empty list opts out of application files. |
| `packages` | `[]` | Exact package names whose JSX should be compiled. This list is independent of application roots and Bun's export conditions. |

[`configure`](../src/options.ts) rejects missing or unknown rendering modes, invalid booleans, empty path strings, malformed package names, and unknown options before registration. Supply lowercase package names such as `@solidjs/router`, without a version, wildcard, or subpath. The factory copies both lists, resolves roots once, and freezes the settings. Changing an input array later leaves the instance intact. With both lists empty, it claims no files.

During setup, `checkTarget` accepts `"browser"` for DOM output and `"bun"` for SSR. Omitting the target selects browser semantics. A contradiction such as `generate: "ssr"` on a browser build throws a `SolidError` that names both choices. Setup can fail before Bun produces a build result, even with `throw: false`.

## Module map

```text
src/
├── index.ts         solid() and Bun hook registration
├── options.ts       Validate the request and freeze build-specific choices
├── selection.ts     Identify a file's owner and input language
├── compile.ts       Call the upstream compiler and select the return loader
├── diagnostics.ts   Preserve the failing phase, source location, and cause
├── tsrx.ts          Select TSRX files for the Solid compiler
├── reactivescript.ts  Associate a dependency with the program that imported it
├── program.ts       Check the ReactiveScript binding's JSON result
└── styles.ts        Connect extracted CSS to the owning module
```

The base adapter uses Bun's builder only in `index.ts`. [`select`](../src/selection.ts) and [`load`](../src/compile.ts) also work with the request fields used by the loader. The optional adapters register their own hooks. Each failure is classified at the operation that caused it, before Bun converts the result to build logs.

## Select a file

[Bun's onLoad contract](https://bun.com/docs/bundler/plugins#onload) distinguishes skipping a module from returning its contents. Filter first on the `file` namespace and `/\.[jt]sx$/`. Match the resolved filename, including the final extension. Treat a match as a candidate.

```text
Resolved file candidate
    │
    ├─ another namespace, extension, or special request ──▶ skip
    │
    ▼
Find the owning package and normalized file location
    │
    ├─ dependency ──▶ selected package? ───yes──┐
    │                      └── no ──▶ skip     │
    └─ application ─▶ inside a root? ─────yes──┤
                           └── no ──▶ skip     │
                                               ▼
                                      Read and transform
                                         /           \
                              code + loader       diagnostic
```

The selector resolves links in roots and candidates, then compares whole path components. A sibling named `src-old` cannot match `src`. A `node_modules` component in the requested or physical path still requires package permission under a selected root. For an external workspace or installed dependency, `packageFile` looks for the nearest named manifest. It stops at the application directory or a `node_modules` boundary so a nested dependency cannot borrow its parent's permission.

Ordinary bundle loads have a file path, an empty or absent `suffix`, and no extra import attributes. A request such as `?raw` needs a resolver that separates the suffix from the file path. Otherwise Bun can fail resolution before `onLoad`. [The loader chaining tests](../tests/build.test.ts) supply that resolver and a second loader. The Solid hook declines the request, leaving its representation to that loader. The [Bun type declarations](https://www.npmjs.com/package/bun-types/v/1.5.0) describe which fields exist only in the bundler.

| Candidate | Default decision | Reason |
| --- | --- | --- |
| `src/client.tsx` | Compile, return `ts` | Application entry with JSX and possible type syntax |
| `src/SeatPicker.tsx` | Compile, return `ts` | A transitive import follows the same rule |
| `src/Badge.jsx` | Compile, return `js` | JSX source without a TypeScript pass |
| `src/seats.ts` | Skip | Bun already handles it |
| `src-old/SeatPicker.tsx` | Skip | A sibling of the selected root |
| `src/SeatPicker.tsx?raw` | Skip special request | The consumer asked for a different representation |
| `@solidjs/router`'s `dist/routers/factory.jsx` | Skip unless the package is selected | Source distribution of a dependency |
| `src/card.tsrx` or `src/cart.rx` | Outside this hook | [Different input contracts](source-formats.md) |

Mixing JSX frameworks inside a selected root requires a narrower root or a different selection policy. The plugin cannot infer renderer intent from a capitalized component name.

## Call the compiler

For an accepted file, pass the original text and a filename that retains the extension to the [public transform](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/compiler/types.d.ts). Set `generate`, `hydratable`, and `dev` from the validated options. Use `@solidjs/web` for renderer helpers. Avoid forwarding unrelated Bun configuration or unvalidated compiler flags.

The boundary has two parts.

| Incoming value | Outgoing value | Why |
| --- | --- | --- |
| Physical `.tsx` file | `{ contents: result.code, loader: "ts" }` | Solid handles JSX. Bun can strip surviving type parameters and annotations. |
| Physical `.jsx` file | `{ contents: result.code, loader: "js" }` | The compiler has already lowered the JSX. |

Preserve the original file's resolution base. The returned module still imports `./seats` and may now import renderer helpers. The bundler resolves relative imports from the physical file by default. A virtual module would have to establish its own resolution base. Returning a live exports object would require evaluating application code during the build.

Check for a string result, including a valid empty string. An absent result, failed read, or thrown compiler diagnostic from an owned module is a build failure. Never recover by returning the original JSX. A skip has meaning only before the plugin accepts the file.

### Source locations and maps

The plugin reads the physical path and supplies a portable filename such as `src/SeatPicker.tsx` or `@solidjs/router/dist/routers/factory.jsx` to the compiler. That filename preserves the input language and the development source location. [The transform tests](../tests/transform.test.ts) compare the development and production labels for the same component.

The compiler can produce a JSON source map string with `sourceMap: true`. Bun can separately produce bundle maps. A correct final position needs both mappings in order.

```text
position in client.js
    └── Bun mapping ────▶ position in transformed TypeScript
                              └── Solid mapping ────▶ original JSX expression
```

The plugin does not request or compose compiler maps. To evaluate a future mapping change, cause an error on a known expression after multiline JSX. A map that lands on an injected helper has lost a stage, even when the filename looks right.

## Report the first failing operation

`SolidError` exposes `phase`, `file` when available, and the original `cause` for wrapped failures. The loader returns Bun error messages for these failures. Inspect `result.logs` with `throw: false` or the build rejection with the default setting. A native compiler can supply only a diagnostic frame. The plugin keeps that text and leaves unavailable coordinates unset.

| Phase | Preserve | Action |
| --- | --- | --- |
| Setup | Invalid option and received value | Stop before adding a loader. |
| Binding load | Compiler version, platform, and underlying import error | Report a build-host problem. No component has been transformed. |
| Read | Portable file identity and I/O cause | Fail the accepted request. |
| Transform | Original diagnostic, filename, and available location | Report the authored location when known. Never guess coordinates in generated code. |
| ReactiveScript check | Each code, rule, message, file, and available start position | Repair the authored equation or syntax and rebuild the program. |
| Resolve or link | Missing specifier and importing file | Let Bun report its own resolution failure. |
| Execute | Renderer identity and first runtime error | Inspect the consuming graph. A successful build cannot exclude a wrong runtime. |

For example, Solid 2 rejects the older `on:click` spelling on a button. The useful diagnostic points to that attribute in `SeatPicker.tsx` and preserves the compiler's advice to use `onClick`. A later error about an unrelated JSX runtime would mean the plugin lost the original cause.

## Keep state local to the build

Share immutable configuration within one setup. Each load owns its source and transform result. No request should change another load's rendering mode, development option, or filename. The base adapter needs no long-lived watchers, timers, or application instances. [Development hosts](hmr.md) have their own resource lifetimes.

If caching is introduced, compare the source identity and contents, compiler revision, effective filename and root, renderer, hydration flag, development settings, and output options before reuse. Keep rejected work out of the success cache. Check a simultaneous SSR and browser build with the [same-input isolation test](plugin-testing.md#keep-builds-independent).
