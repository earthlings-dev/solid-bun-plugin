# Debug original source in a Bun bundle

[Overview](../README.md) · [Loader internals](internals.md#source-locations-and-maps) · [Testing](plugin-testing.md)

An exception in `client.js` may come from a property read inside JSX. Solid inserted helpers and Bun minified them. To recover the authored location, enable both map consumption and output on the [seat picker build](getting-started.md#connect-the-compiler-to-bun).

```ts
import { solid } from "@earthlings/solid-bun-plugin"

await Bun.build({
  entrypoints: ["./src/client.tsx"],
  target: "browser",
  outdir: "./dist",
  minify: true,
  sourcemap: "linked",
  inputSourcemaps: true,
  plugins: [solid({ generate: "dom" })],
})
```

Serve the linked map alongside its script during debugging. For a server build, use the server entry, `target: "bun"`, and `generate: "ssr"`. Keep server maps private. A map can contain complete source files, including comments and code removed by minification.

The [single-script helper](getting-started.md#optimize-a-single-script) accepts `sourcemap: true`. Bun consumes the compiler map and emits an external map that refers to the original JSX. The helper returns Bun's script and map unchanged. The script can include a debug ID and has no public map link. Use a `SourceMap` response header if you want to make that map available to a debugger.

## Which position does each stage know?

Consider the failing expression exercised in [Chromium](../browser/app.test.ts). The [Bun server case](../tests/maps.test.ts) also includes a TypeScript non-null assertion, which disappears during compilation.

```tsx
function Ticket(props) {
  return (
    <section>
      <p>{props.seat.toUpperCase()}</p>
    </section>
  )
}
```

Render `<Ticket />` without a seat. Chromium reports the failed call and JavaScriptCore can report the preceding property read. The two columns differ even though the underlying mistake is the same. Follow each engine's actual frame through the map.

```text
Authored Ticket.tsx
    │ Solid transform with sourceMap: true
    ▼
Generated JavaScript or TypeScript + original positions
    │ attach a data URL after any stylesheet import
    ▼
Bun linker and minifier with inputSourcemaps: true
    │
    ├──▶ final script ──▶ runtime exception at a generated position
    └──▶ bundle map ◀───────────────────────────────┘
             │
             ▼
       Ticket.tsx, line containing the failed read
```

The [map adapter](../src/maps.ts) checks that a compiler map has one source and its content. Bun resolves that source from the physical module's directory. Writing `src/Ticket.tsx` into the map for a file already inside `src` could duplicate the directory. The adapter supplies `Ticket.tsx` and omits native file paths and source roots. The full original text stays in `sourcesContent`.

## Choose the output

| Build settings | What the consumer receives |
| --- | --- |
| No `sourcemap`, or `"none"` | No bundle map. The plugin attaches no compiler map. |
| `sourcemap: "linked"` alone | A separate map linked from the script. Bun can point to the module text it received, including generated code. |
| `"linked"` and `inputSourcemaps: true` | A separate composed map with a link from the script. |
| `"external"` and `inputSourcemaps: true` | A separate composed map without a public link. Control access to the file itself. |
| `"inline"` and `inputSourcemaps: true` | The map travels inside the distributed script. Anyone receiving the script also receives its embedded sources. |

[Solid's compiler](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/compiler/README.md#source-maps) maps JSX expressions and composes the internal TSRX projection back to `.tsrx`. The [ReactiveScript emitter](https://github.com/solidjs/reactivescript/blob/eb31e297a9047b6f3a251814348b392f413ce1e9/compiler/src/emit.rs#L1832-L1888) reports the authored line and its first nonblank column. The adapter carries that precision through each checked module. A hoisted template literal or injected helper may have no authored position. Inspect an executable expression before drawing conclusions about a surrounding generated line.

[Paired server-function builds](server-functions.md) enable input maps with output maps. For modules containing directives, the map starts at the transformed module. Mapping a client proxy to the complete original file would publish its server implementation.

## Diagnose a plausible but wrong location

1. Inspect the final map's `sources` and `sourcesContent`. A correct filename paired with generated renderer calls means the original mapping did not survive.
2. Check both build options. [Bun follows inline data URLs for plugin results](https://bun.com/docs/bundler#inputsourcemaps). A separate input map beside the file is insufficient. Bun may ignore invalid or oversized maps without failing the build.
3. Decode the final position using `SourceMap` from `node:module`. Convert one-based stack line and column numbers to zero-based offsets before calling `findEntry`. Compare the returned source, line, and column to the expression. The tests cover real browser and server exceptions as well as normal and minified outputs.
4. Identify the host. Bun's HTML development server, `--compile`, and `--dts` do not follow these input comments. Use a regular `Bun.build` reproduction for composed debugging. These checks cover JavaScript locations. Extracted CSS has a separate mapping problem.
