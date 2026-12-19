# Design decisions

[Overview](../README.md) · [Architecture](architecture.md) · [Internals](internals.md) · [Source formats](source-formats.md)

Each choice below protects behavior you can observe in the [running example](getting-started.md). A simpler approach can work when the application has different requirements.

## The first frame can be right

Start with the [seat picker](getting-started.md). Both versions below show the correct initial availability. One moves a read outside the expression Solid tracks.

```diff
  const [remaining, setRemaining] = createSignal<number>(capacity)
+ const initial = remaining()

- disabled={remaining() === 0}
+ disabled={initial === 0}
```

After the last click the live text can say `0 left` while the button stays enabled. The clamped setter hides the extra click by keeping the value at zero. A test that checks only the number would pass. The disabled property and the number of handler invocations distinguish the implementations.

That difference is why this plugin needs access to JSX *before* a generic JSX transform evaluates component arguments. Consider these conceptual translations of one child expression. They illustrate evaluation order, without prescribing the compiler's spelling.

```text
<span>{remaining()}</span>
    ├── eager factory argument ──▶ pass the current number once
    └── tracked binding ─────────▶ read on mount and after signal changes
```

Changing the JSX import source changes which factory is called. It cannot recover the original expression once the factory receives only a number. A static label such as `<span>Seats</span>` would hide the difference. Other renderers that intentionally consume factory calls can use [Bun's built-in JSX settings](https://bun.com/docs/runtime/jsx) directly.

## Preserve syntax up to the compiler

| Tool | What it owns | Why the order matters |
| --- | --- | --- |
| TypeScript language service | Types for JSX, props, and imports | `jsx: "preserve"` and `jsxImportSource: "@solidjs/web"` keep editor assumptions aligned with Solid 2. |
| Bun `onLoad` | The resolved module's original contents | The hook is early enough to supply unmodified JSX to Solid. |
| `@solidjs/compiler` | Template creation, reactive bindings, event handling, and SSR generation | The compiler sees the expression's syntax and knows which renderer will consume it. |
| Bun's `ts` or `js` loader | Remaining language syntax and imports | The next pass sees a module whose JSX has already been lowered. |

A generic TypeScript pass that truly preserves JSX can precede Solid in another toolchain. In this design it would duplicate parsing, require another source-map boundary, and risk losing useful syntax. The [upstream compiler](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/compiler/src/compiler.rs) already chooses its parser from the filename.

### Why the native compiler

Solid publishes both a [native compiler and a Babel integration](https://docs.solidjs.com/getting-started/manual-setup/#use-another-bundler). The native package exposes the per-module operation the Bun hook needs. The plugin can pass its source directly to the package's public JavaScript interface without adopting another bundler or maintaining its own JSX language rules.

The cost is a platform binding that must actually load in Bun. Record that as a separate [compatibility test](upstream-testing.md#check-a-version-change). An existing Babel pipeline may reasonably choose the Babel integration. A silent switch after a native load failure would change the transformation and obscure which compiler produced the artifact. Report the original error instead.

### Why a JavaScript hook

[Bun's native `onBeforeParse` hook](https://bun.com/docs/bundler/plugins) has its own plugin interface. A native binding for JavaScript needs a separate adapter to run on Bun's parser threads. The default path calls the supported `transform` interface in `onLoad`. The optional [Rust bridge](native.md) embeds the pinned compiler directly for selected local JSX. It trades a platform-specific build and a narrower option set for parallel compilation. Compare emitted bytes and measured build times before adopting it.

## Let Bun build the graph once

The file `SeatPicker.tsx` needs the *spelling* of `capacity` to compile its expression. Its value is needed later when the component executes. This timing determines how much work the loader should do.

| Source change | During compilation | During execution |
| --- | --- | --- |
| Use the literal `2` | Solid can emit the literal in the component. | The signal starts at two. |
| Import `capacity` from `./seats` | The transform can leave an ESM import. Bun resolves it. | The application reads the imported number. |
| Import a type with `import type` | Type syntax can disappear during Bun's TypeScript pass. | There is no corresponding runtime value. |
| Import a second component from `./Label` | Bun resolves the import and offers `Label.tsx` to the loader too. | Solid creates the child under its parent. |

Compiling one file at a time works because the plugin never evaluates the component to discover the HTML. An inner bundle per component would risk packaging the same renderer repeatedly, erasing the ordinary import edges the development server needs, and doing unnecessary work. A transform that genuinely needs imported *values* at build time would need a different design. [ReactiveScript](source-formats.md#reactivescript-needs-the-program) gives another reason to look beyond one file, because its checker follows a program.

## Choose rendering explicitly

Two browser builds can both have `target: "browser"`. One creates a button inside an empty root. The second has to claim the button already present in server HTML. Inferring `hydratable` from the target cannot distinguish them.

The factory requires `generate` and makes `hydratable` independent of `dev`. A minified production bundle may need to hydrate. A local demo with diagnostics enabled may have no server at all. [The artifact matrix](architecture.md#choose-the-artifact-first) shows the combinations.

## Keep selection narrow and errors visible

A blanket `.tsx` filter can capture another renderer's files in a mixed project. Excluding every dependency also breaks a real use case. [Solid Router's source export](solid-router.md#follow-the-package-export) contains JSX several imports below its entry. Give the application explicit control of its source roots and supported package names.

An unrelated file should reach the next loader. A syntax error in an owned file should fail this build. Falling through on that error can produce output from a different JSX transform and turn a precise diagnostic into a broken page.

## Choose the smallest owner that can deliver the behavior

The same seat picker can be a static illustration, a live component, or a control that spends real inventory. An integration that owns too little can silently ship a database operation. One that owns too much can force a widget to adopt a server and a router.

| Decision | What the simpler approach loses | When the simpler approach works |
| --- | --- | --- |
| Forward an inline [compiler map](source-maps.md) | A linker alone sees the generated helpers. A correct filename can point to the wrong expression. | An application intentionally distributes no source maps. |
| Register a [runtime preload](runtime.md) explicitly | Calling the build factory inside a module arrives too late for its static imports. | A prebuilt server entry contains no application JSX. |
| Use [Solid's refresh runtime](hmr.md) | A host that accepts the module without patching live components can leave stale UI. | A full reload is safe when reconstructing state is cheap. |
| Compile [server functions](server-functions.md) as a pair | Rendering HTML creates no client proxy or matching HTTP registration. | A client-only counter needs no shared inventory or endpoint. |

The application supplies routes and access checks because it knows the authenticated principal, what each operation may change, and which URLs to expose. A library imported for JSX compilation cannot infer those choices safely. A framework can compose the same entry points with its own conventions.

## Defer optimization until the cost is known

The initial design keeps no plugin cache or worker pool. The [compiler wrapper](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/compiler/index.js) schedules `transformAsync` through a promise that calls `transform`. Awaiting it alone establishes no parallel execution.

Before adding a cache, separate cold binding startup, file reads, compiler time, and linking. Compare a fresh build, an unchanged repeat, a leaf edit, and a shared dependency edit. Keep the fixture, target, runtime conditions, and output checks constant. If caching becomes worthwhile, [the isolation cases](plugin-testing.md#keep-builds-independent) define which results must never cross builds.
