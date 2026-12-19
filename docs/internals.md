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
  readonly refresh?: boolean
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
| `refresh` | `false` | Enable the [component refresh pass](hmr.md) in the HTML development host. Requires `dev: true` and `generate: "dom"`. |
| `sourceRoots` | `["./src"]` | Directories containing application JSX. Resolve relative entries from the working directory at factory creation. An empty list opts out of application files. |
| `packages` | `[]` | Exact package names whose JSX should be compiled. This list is independent of application roots and Bun's export conditions. |

[`configure`](../src/options.ts) rejects missing or unknown rendering modes, invalid booleans, empty path strings, malformed package names, and unknown options before registration. Supply lowercase package names such as `@solidjs/router`, without a version, wildcard, or subpath. The factory copies both lists, resolves roots once, and freezes the settings. Changing an input array later leaves the instance intact. With both lists empty, it claims no files.

During setup, `checkTarget` accepts `"browser"` for DOM output and `"bun"` for SSR. Omitting the target selects browser semantics. A contradiction such as `generate: "ssr"` on a browser build throws a `SolidError` that names both choices. Setup can fail before Bun produces a build result, even with `throw: false`.

## Module map

```text
src/
├── index.ts         Public solid() factory
├── browser.ts       Return one minified Bun script and its optional map
├── components.ts    Register the component and directive hooks with Bun
├── application.ts   Join SSR, hydration, public assets, and registration
├── pair.ts          Check shared source and function identities across builds
├── production.ts    Configure browser tree shaking and cross-module minification
├── assets.ts        Build the asset manifest and encode public representations
├── representations.ts   Negotiate an encoding and validate the cached response
├── discovery.ts     Generate route imports from a single page scan
├── server.ts        Assemble streaming responses and HTTP routes
├── document.ts      Render the shared HTML shell and hydration script
├── revisions.ts     Activate candidates and drain old responses
├── development.ts   Observe edits and notify open clients
├── bake.ts          Register the framework and select the renderer per load
├── native.ts        Expose the standalone Rust compiler plugin
├── parser.ts        Register the parser and collect coordinated inputs
├── executable.ts    Embed the completed application in a server executable
├── runtime.ts       Install a process-local loader from a preload
├── server-functions.ts  Build browser references and the matching server handler
├── options.ts       Validate the request and freeze build-specific choices
├── selection.ts     Identify a file's owner and input language
├── compile.ts       Call the upstream compiler and select the return loader
├── maps.ts          Pass a portable compiler map to the linker
├── refresh.ts       Connect Solid's refresh calls to Bun's browser API
├── diagnostics.ts   Preserve the failing phase, source location, and cause
├── tsrx.ts          Select TSRX files for the Solid compiler
├── reactivescript.ts  Associate a dependency with the program that imported it
├── program.ts       Check the ReactiveScript binding's JSON result
└── styles.ts        Connect extracted CSS to the owning module
```

The [build adapter](../src/components.ts) registers `load`, which translates a compiler failure into a Bun diagnostic. The [runtime adapter](runtime.md) supplies the file namespace and calls `compile` directly so the importing program receives a rejected import. Both use [`select`](../src/selection.ts). The optional language adapters register their own hooks.

## Select a file

[Bun's onLoad contract](https://bun.com/docs/bundler/plugins#onload) distinguishes skipping a module from returning its contents. Filter first on the `file` namespace and `/\.[jt]sx?$/`. An ordinary `.ts` or `.js` can contain a server directive. Only `.tsx` and `.jsx` continue to the JSX compiler. The following selector describes the default plugin.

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
                                        Read source
                                             │
                          recognized directive? ──yes──▶ diagnostic
                                             │ no
                                    JSX or TSX? ──no──▶ delegate or label dev primitives
                                             │ yes
                                             ▼
                                     Solid transform
                                         /       \
                              code + loader     diagnostic
```

The selector resolves links in roots and candidates, then compares whole path components. A sibling named `src-old` cannot match `src`. A `node_modules` component in the requested or physical path still requires package permission under a selected root. For an external workspace or installed dependency, `packageFile` looks for the nearest named manifest. It stops at the application directory or a `node_modules` boundary so a nested dependency cannot borrow its parent's permission.

Ordinary bundle loads have a file path, an empty or absent `suffix`, and no extra import attributes. A request such as `?raw` needs a resolver that separates the suffix from the file path. Otherwise Bun can fail resolution before `onLoad`. [The loader chaining tests](../tests/build.test.ts) supply that resolver and a second loader. The Solid hook declines the request, leaving its representation to that loader. The [Bun type declarations](https://www.npmjs.com/package/bun-types/v/1.5.0) describe which fields exist only in the bundler.

| Candidate | Default decision | Reason |
| --- | --- | --- |
| `src/client.tsx` | Compile, return `ts` | Application entry with JSX and possible type syntax |
| `src/SeatPicker.tsx` | Compile, return `ts` | A transitive import follows the same rule |
| `src/Badge.jsx` | Compile, return `js` | JSX source without a TypeScript pass |
| `src/seats.ts` | Check and delegate | No server directive, so Bun handles the ordinary TypeScript. |
| `src/reservations.ts` | Reject a recognized directive | Only [paired builds](server-functions.md) create proxies and register the matching implementation. |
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

Set `inputSourcemaps: true` and enable `sourcemap` on `Bun.build`. [`maps.ts`](../src/maps.ts) validates a single input, removes the native file location, and appends the map after any generated stylesheet import. Bun resolves the input name from the module's directory. [Composed source maps](source-maps.md) walks through a real exception, differences in precision, and the privacy boundary for server functions.

## Report the first failing operation

`SolidError` exposes `phase`, `file` when available, and the original `cause` for wrapped failures. The loader returns Bun error messages for these failures. Inspect `result.logs` with `throw: false` or the build rejection with the default setting. The plugin preserves the compiler's text and reads a trailing `(line:column)` when present. The Bun HTML overlay expects a positive line number for a structured location. Without one the adapter leaves the filename in the text and omits the location. See [error recovery](hmr.md#recover-after-an-error).

| Phase | Preserve | Action |
| --- | --- | --- |
| Setup | Invalid option and received value | Stop before adding a loader. |
| Binding load | Compiler version, platform, and underlying import error | Report a build-host problem. No component has been transformed. |
| Read | Portable file identity and I/O cause | Fail the accepted request. |
| Transform | Original diagnostic, filename, and available location | Report the authored location when known. Never guess coordinates in generated code. |
| Check | A directive or registration conflict, or a ReactiveScript diagnostic with its code, rule, and available position | Check which build owns the operation. For ReactiveScript, repair the equation or syntax and rebuild the program. |
| Resolve or link | Missing specifier and importing file | Let Bun report its own resolution failure. |
| Execute | Renderer identity and first runtime error | Inspect the consuming graph. A successful build cannot exclude a wrong runtime. |

For example, Solid 2 rejects the older `on:click` spelling on a button. The useful diagnostic points to that attribute in `SeatPicker.tsx` and preserves the compiler's advice to use `onClick`. A later error about an unrelated JSX runtime would mean the plugin lost the original cause.

## Keep state local to the build

Share immutable configuration within one setup. Each load owns its source and transform result. No request should change another load's rendering mode, development option, or filename. The base adapter needs no long-lived watchers, timers, or application instances. [Development hosts](hmr.md) have their own resource lifetimes.

If caching is introduced, compare the source identity and contents, compiler revision, effective filename and root, renderer, hydration flag, development settings, and output options before reuse. Keep rejected work out of the success cache. Check a simultaneous SSR and browser build with the [same-input isolation test](plugin-testing.md#keep-builds-independent).
