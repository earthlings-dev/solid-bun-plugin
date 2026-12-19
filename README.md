# solid-bun-plugin

Compile Solid components in a Bun build, from a small browser app to a server-rendered page that becomes interactive in place.

`@earthlings/solid-bun-plugin` exports a Solid 2 compiler plugin for `Bun.build`. Try the [seat picker](docs/getting-started.md) directly from this checkout with Bun 1.5 and a browser.

```sh
bun install --frozen-lockfile
bun run example
```

Open the printed address and click the button twice. Stop the server with `Ctrl+C` before starting a different example. Set `PORT` to change the default port of `3000`.

| Command | Open | What to check |
| --- | --- | --- |
| `bun run example` | `/` | A client bundle mounts into an empty page. |
| `bun run example:ssr` | `/` | The HTML already contains the button. Hydration makes it interactive. |
| `bun run example:router` | `/seats` | Follow Home and use Back. Navigation stays mounted. |
| `bun run dev` | `/` | Type a note, reserve a seat, and edit the picker label. The note survives a compatible component update. |
| `bun run dev:reload` | `/` | Repeat the edit with full page reloads. Compare the note and counter. |
| `bun run example:runtime` | Terminal | A preload compiles the server entry and prints the button as HTML. This command exits. |
| `bun run example:functions` | `/` in two tabs | Make a reservation in each tab. The server counts down from the same two seats. |

## What changes after a click

Consider a button whose text and disabled state both depend on the remaining seats. After the last reservation, the *same* button should show zero seats and refuse another click. Producing valid JavaScript is only the first part of that contract.

```text
                 click                    click
  2 seats left ──────────▶ 1 seat left ──────────▶ 0 seats left
     enabled                 enabled                 disabled
```

Solid's compiler turns JSX into operations that update the button. Bun resolves the component's imports, processes the remaining TypeScript, and bundles the result. On a server, the same component needs a different transform to produce HTML. The browser must then attach behavior to the button already in that HTML.

## Use the plugin in a build

With the [package installed from a local checkout](docs/getting-started.md#prepare-an-empty-example-directory), create a plugin for each build. By default it processes `.tsx` and `.jsx` under `./src`. The application supplies `solid-js` and `@solidjs/web`. The plugin loads `@solidjs/compiler` on the build host.

```ts
import { solid } from "@earthlings/solid-bun-plugin"

await Bun.build({
  entrypoints: ["./src/client.tsx"],
  outdir: "./dist",
  target: "browser",
  plugins: [solid({ generate: "dom" })],
})
```

For a server-rendered page, [pair a server build with a hydrating browser build](docs/ssr.md#pair-the-builds). The application owns the HTML response, routes, and initial data. [Solid Router](docs/solid-router.md) demonstrates how to opt in to dependency JSX. [TSRX and ReactiveScript](docs/source-formats.md) have separate experimental plugins for their additional outputs and checks.

**Before adding `"use server"`**, use the [paired server-function build](docs/server-functions.md). The ordinary plugin rejects recognized directives in selected scripts. A file outside its selection, a raw import, or another loader can bypass that check. Keep private code in server modules, review the browser artifacts and maps, and authorize every operation on the server.

## Choose a starting point

| I want to… | Read |
| --- | --- |
| Build a browser example with this checkout | [Getting started](docs/getting-started.md) |
| Follow one component through Bun, the compiler, and the renderer | [Architecture](docs/architecture.md) |
| Understand why a JSX setting alone misses the behavior | [Design decisions](docs/design-decisions.md) |
| Configure the loader, select files, or diagnose a failed transform | [Plugin internals](docs/internals.md) |
| Debug an exception in the original JSX | [Composed source maps](docs/source-maps.md) |
| Run Solid source directly in Bun or its test runner | [Runtime preloads](docs/runtime.md) |
| Call a server operation from a browser component | [Server functions](docs/server-functions.md) |
| Serve HTML and hydrate the existing button | [Server rendering and hydration](docs/ssr.md) |
| Add navigation without losing JSX inside a dependency | [Solid Router](docs/solid-router.md) |
| Distinguish JSX, TSRX, and ReactiveScript inputs | [Source formats](docs/source-formats.md) |
| Diagnose stale output or investigate stateful updates | [Watch mode and HMR](docs/hmr.md) |
| Run build and browser checks | [Plugin testing](docs/plugin-testing.md) |
| Check a compiler, runtime, or router upgrade | [Upstream testing](docs/upstream-testing.md) |
| Review types, reactive reads, and import boundaries | [Type checking and linting](docs/linting.md) |

The [reference versions](docs/upstream-testing.md#reference-versions) describe the tested Solid 2 stack on Linux x64. Solid 1 and other platforms are outside this support range.
