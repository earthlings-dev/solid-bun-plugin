# Compile components on Bun's parser threads

[Overview](../README.md) · [Compiler decisions](design-decisions.md) · [Build options](internals.md) · [Tests](plugin-testing.md)

Both compilation paths use Solid's native compiler. The difference is where the bundler calls it. The ordinary hook enters JavaScript for each selected component and calls the Node-API binding. The optional Rust hook receives bytes directly on Bun's parser threads.

```text
                              Bun resolves the file
                                      │
                         ┌────────────┴─────────────┐
                         ▼                          ▼
                     onLoad                   onBeforeParse
                         │                          │
                 JavaScript adapter            Rust adapter
                         │                          │
                 @solidjs/compiler           solidjs_compiler
                         │                          │
                         └────────────┬─────────────┘
                                      ▼
                         Bun parses JS or TS and links
```

## Build and use the addon

On the Linux x64 reference host, use Rust 1.100 or newer and run `bun run build:native` in the checkout. Cargo builds the release library from [the locked crate](../native/Cargo.toml) using edition 2024 and resolver 3. The build copies it to `native/solid.node`. The package ships Rust source, the lockfile, and the public tool configuration. It does not install a platform binary or build one on import. Rebuild an older local addon before using this factory. The binding accepts the renderer names `dom` and `ssr`.

```ts
import { solidNative } from "@earthlings/solid-bun-plugin/native"

await Bun.build({
  entrypoints: ["./src/client.tsx"],
  target: "browser",
  outdir: "./dist",
  plugins: [solidNative({ generate: "dom" }, "./native/solid.node")],
})
```

The second argument identifies the built addon relative to the factory's working directory, or an absolute path at runtime. When consuming the installed package, build the crate in the package's `native/` directory with `cargo build --release --locked` and copy `target/release/libsolid_bun_native.so` to your chosen `.node` file. Use the exact compiler revision in the manifest. [Solid's Rust entry](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/compiler/src/lib.rs#L1-L18) declares the embedding interface unstable.

| Requirement | Choose |
| --- | --- |
| Ordinary local JSX or TSX, including hydratable DOM and SSR output | Compare `solidNative` with `solid` on the target project. |
| Selected dependency packages, composed maps, browser refresh, or the HTML host | Use `solid`. The native entry rejects these configurations. |
| Server functions | Use `buildApplication` or `buildServerFunctions`. Both accept `nativeAddon` for selected local components. |
| Running TSX directly | Use [the runtime preload](runtime.md). Bun's parser hook belongs to the bundler. |

The [standalone factory](../src/native.ts) uses the [parser registration](../src/parser.ts) to supply compiler settings as a per-build Node-API external. [The Rust implementation](../native/src/lib.rs) borrows the settings, checks physical root membership and loader kind, and passes selected source to the compiler. A typed text import stays text. The Bun SDK owns the output buffer release callback. An invalid component must stop compilation. Ordinary JS and TS continue through the shared directive checks.

## Use the parser in a coordinated build

After `bun run build:native`, run the following from a module in `example/` with that directory as the working directory. The [office options](../example/options.ts) include the router's JSX package, file-based routes, and server functions.

```ts
import { buildApplication, loadApplication } from "@earthlings/solid-bun-plugin/application"
import { serveApplication } from "@earthlings/solid-bun-plugin/server"
import { options } from "./options"

const build = await buildApplication({ ...options, nativeAddon: "../native/solid.node" })
const server = serveApplication(await loadApplication(build), { port: 0 })
console.log(new URL("/seats", server.url).href)
```

Open the URL, submit a reservation, and check `/api/count` for `1`. Stop the server with `Ctrl+C`. The path resolves against the build's working directory. A missing or outdated addon fails an eligible build. The server module and [executables](executables.md) have no runtime dependency on that file.

The coordinator chooses the compiler before loading a component. Composed maps require the JavaScript adapter for the whole pair. Without maps, selected dependency JSX and ordinary JS and TS still go through that adapter. Local JSX and TSX can run on parser threads. The standalone `solidNative` configuration restrictions apply to that separate factory.

```text
onLoad selects a local component ──────────▶ expected physical paths
            │                                       │
            ▼                                       │
onBeforeParse reads the input                       │
            │                                       │
            ▼                                       │
Solid lowers directives and JSX ──▶ source and IDs   │
            │                            │          │
            ▼                            ▼          ▼
Bun links the graph ────────────▶ onEnd checks inputs and registrations
                                         │
                                         ▼
                              start the next pass or return the pair
```

Returning source from `onLoad` can [skip the parser callback](https://github.com/oven-sh/bun/blob/a04efd85d90501b674357b8fa00df0e345e52187/src/bundler/ThreadPool.rs#L144-L158). The hook records the selected path and lets Bun read the file. The [build channel](../native/src/coordination.rs) carries exactly the source the parser saw, including the original text of a directive module, back to the coordinator. Reopening that file after linking could attribute a later edit to the emitted JavaScript. Only the private build process receives these observations.

Each renderer has its own channel. The end hook rejects missing or unexpected inputs and passes the observations to the same [coordinator](../src/pair.ts) as an ordinary build. Standalone parser jobs have no channel and reject server directives. The [integration tests](../native/bridge.test.ts) change a shared component between passes, inspect browser proxies, execute the private application, and confirm that composed maps work with no addon present.

## Check the native bridge

From the checkout root, use the ordinary Cargo commands below. The formatter uses nightly options for imports and layout. Compilation uses stable Rust. The last command requires [Cargo-deny](https://embarkstudios.github.io/cargo-deny/).

```sh
cargo +nightly fmt --manifest-path native/Cargo.toml
cargo clippy --manifest-path native/Cargo.toml --locked --release --all-targets -- -D warnings
cargo test --manifest-path native/Cargo.toml --all-targets --all-features
cargo test --manifest-path native/Cargo.toml --doc
cargo deny --manifest-path native/Cargo.toml check
```

Cargo emits a `cdylib` for Bun and an `rlib` for Rustdoc. The example checks that parser threads can safely share a build's settings. Rustdoc runs outside Bun, so the test dependency enables `napi`'s `dyn-symbols` feature. The release addon keeps its existing Node-API feature selection. The JavaScript factory needs only the `.node` file built from the shared library.

The crate denies unsafe code. Bun's SDK exposes the Node-API external through an unsafe pointer conversion. The parser callback permits that single read and borrows the validated settings for the duration of the callback. The Node-API macros generate their registration code separately. The production Rust callers of `configure`, `capture`, and `inputs` are the generated Node-API wrappers. JavaScript calls them during build setup and completion.

The [Clippy configuration](../native/clippy.toml) records duplicate crate names by upstream owner. Bun's macro depends on Node-API 2 while the bridge uses Node-API 3. The two families bring their own derive, conversion, constructor, and loading dependencies. Solid's HTML dependencies and Oxc use different `phf` versions, and the procedural macros use different `syn` versions. Revisit the list with `cargo tree --manifest-path native/Cargo.toml --target all --duplicates` when updating either side.

The [source policy](../native/deny.toml) permits crates.io and the public Solid repository. Git dependencies require a revision. The Rust compiler crate declares version `0.0.0` at the selected commit. Cargo checks that version as well as the exact Git revision. The JavaScript binding has its own npm version.

## Interpret the benchmark

For end-to-end results run `bun run bench:native`. The [coordinated benchmark](performance.md#measure-a-component-edit) alternates compilers for each edit, compares route and server-function metadata, and renders the edited page. Setup, linking, minification, and compression contribute to the total. A small graph may finish faster with the ordinary adapter.

Run `bun run test:native`. [The workload](../native/bridge.test.ts) uses the runnable picker, including its signal, type annotation, event handler, and TypeScript dependency. It builds three graphs for each renderer with hydration enabled.

| Graph | What contributes to the cost |
| --- | --- |
| `single` | One picker, where setup and linking can dominate the transform. |
| `repeated` | 128 copies of the picker, each in a separate module. |
| `schedule` | 128 linked components with pickers, nested events, conditional rooms, and lists of dates. |

1. Build each path once and compare the emitted JavaScript byte for byte.
2. Alternate execution order over nine measured pairs. Report median wall time in milliseconds for each mode.
3. Execute the server bundle and check the rendered output. Reject a server directive, preserve a raw text import, and surface malformed JSX.

The measurements cover warmed end-to-end builds. They exclude the cost of building the Rust library. The schedule exercises four recurring component shapes. Compare cold starts, your own pages, and the package distribution cost before expanding adoption. If the native hook saves little on your graph, keep the regular adapter and its broader feature set. [Bun's native plugin contract](https://bun.com/docs/bundler/plugins#onbeforeparse) and the Rust compiler revision both need review on upgrades.
