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

On the Linux x64 reference host, use a Rust toolchain compatible with the pinned dependencies and run `bun run build:native` in the checkout. Cargo builds the release library from [the locked crate](../native/Cargo.toml). The build copies it to `native/solid.node`. The package ships Rust source and the lockfile. It does not install a platform binary or build one on import.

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
| Server functions | Use the coordinated build. Both ordinary compiler paths guard directives. |
| Running TSX directly | Use [the runtime preload](runtime.md). Bun's parser hook belongs to the bundler. |

The [TypeScript factory](../src/native.ts) supplies compiler settings as a per-build Node-API external. [The Rust implementation](../native/src/lib.rs) borrows the immutable settings, checks physical root membership and loader kind, and passes selected source to the compiler. A typed text import stays text. The Bun SDK owns the output buffer release callback. An invalid component must stop compilation. Ordinary JS and TS continue through the shared directive checks.

## Interpret the benchmark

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
