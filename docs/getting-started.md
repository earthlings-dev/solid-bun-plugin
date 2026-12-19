# Build a seat picker with Bun and Solid

[Overview](../README.md) · [Architecture](architecture.md) · [Type checking](linting.md) · [Server rendering](ssr.md)

Use a small browser app to isolate the work a Solid loader must do. A component imports a number from another module, reads a signal in two places, and handles a real click. A static greeting could survive a broken transform that captures only the initial value.

To run the [checked-in application](../example/build.ts), run `bun install --frozen-lockfile` and `bun run example` in the checkout, then [observe the result](#observe-the-result). The steps below build the same application in a separate directory. [Plugin internals](internals.md#factory) lists all the options.

## Prepare an empty example directory

Use Bun, a browser, and a platform where the Solid compiler binding can load. The [reference versions](upstream-testing.md#reference-versions) identify the tested configuration. The plugin exports TypeScript directly, so no package build step is needed.

Run these commands in an empty application directory next to the `solid-bun-plugin` checkout. Adjust the relative dependency path if your checkout has a different name. This uses the local package and requires no registry release of the plugin.

```sh
bun init -y
bun add --exact solid-js@2.0.5 @solidjs/web@2.0.5
bun add --dev ../solid-bun-plugin
mkdir -p src
```

The two runtime packages belong to the application. Only the build process imports the compiler. In the generated `tsconfig.json`, use the [Solid web JSX settings](linting.md#configure-the-editor) in place of any React defaults. The generated example entry can stay unused. The build below names its entry explicitly.

```text
example/
├── build.ts            Runs in Bun and serves two finished files
├── index.html          Supplies the empty mount point
├── tsconfig.json       Supplies JSX types to the editor
└── src/
    ├── client.tsx      Mounts the application
    ├── SeatPicker.tsx  Owns the button and signal
    └── seats.ts        Supplies the starting value
```

## Keep the starting value in another module

Create `src/seats.ts`. The explicit `number` type lets the example represent more than the literal value `2`.

```ts
export const capacity: number = 2
```

Create `src/SeatPicker.tsx`. The body sets up state once. Reading `remaining()` in the JSX lets Solid track the text and the disabled property independently. An event handler supplies a function that computes the next value from the previous one.

```tsx
import { createSignal } from "solid-js"
import { capacity } from "./seats"

export function SeatPicker() {
  const [remaining, setRemaining] = createSignal<number>(capacity)

  return (
    <button
      type="button"
      disabled={remaining() === 0}
      onClick={() => setRemaining(n => Math.max(0, n - 1))}
    >
      Reserve · {remaining()} left
    </button>
  )
}
```

Create `src/client.tsx`. Pass a function to [`render`](https://docs.solidjs.com/reference/solid-web/rendering-ssr/render/) so Solid creates the component inside the root it owns. The exported disposer is useful to a host that removes the application while the page is still open.

```tsx
import { render } from "@solidjs/web"
import { SeatPicker } from "./SeatPicker"

const root = document.getElementById("root")
if (!root) throw new Error("Missing #root")

export const dispose = render(() => <SeatPicker />, root)
```

Create `index.html`. The script requests the **bundle**. The browser never has to parse a TypeScript module.

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <title>Reserve a seat</title>
  </head>
  <body>
    <main id="root"></main>
    <script type="module" src="/client.js"></script>
  </body>
</html>
```

## Connect the compiler to Bun

Create `build.ts` next to `index.html`. The default selector takes JSX under `src` and skips installed packages. The [router example](solid-router.md) shows when to opt a dependency in.

```ts
import { solid } from "@earthlings/solid-bun-plugin"

const build = await Bun.build({
  entrypoints: ["./src/client.tsx"],
  target: "browser",
  outdir: "./dist",
  naming: "[name].[ext]",
  plugins: [solid({ generate: "dom" })],
  throw: false,
})

if (!build.success) throw new AggregateError(build.logs, "Client build failed")

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 3000,
  routes: {
    "/": () => new Response(Bun.file("./index.html")),
    "/client.js": () => new Response(Bun.file("./dist/client.js")),
  },
})
console.log(server.url.href)
```

The [Bun loader](https://bun.com/docs/bundler/plugins) receives the resolved file before Bun applies its own JSX lowering. [Solid's compiler](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/compiler/README.md) needs the original filename to select the parser. Its JSX transform can leave TypeScript syntax for Bun to remove. The loader returns source, and Bun follows the remaining imports. The server starts only after a successful build, so a failed compile cannot start a new server pointing at yesterday's file.

For this application, the essential operation inside [`compile.ts`](../src/compile.ts) is small. The complete loader also checks file ownership, distinguishes read and transform errors, and preserves a portable source name.

```ts
import { transform } from "@solidjs/compiler"

function compileSeatPicker(source: string) {
  const result = transform(source, { filename: "src/SeatPicker.tsx", generate: "dom", hydratable: false, dev: false })
  return { contents: result.code, loader: "ts" }
}
```

This excerpt explains the loader boundary. Leave it in the plugin. Applying a second JSX pass in the application could change how the same expression is evaluated.

## Optimize a single script

For an entry that produces one self-contained ES module, use the [browser helper](../src/browser.ts). The [checked-in example](../example/build.ts) uses this path. Replace the plugin import, build call, and success check above with the following code. Keep the server that serves `dist/client.js`.

```ts
import { buildBrowserScript } from "@earthlings/solid-bun-plugin/browser"

const result = await buildBrowserScript({ entrypoint: "./src/client.tsx", sourcemap: true })
await Bun.write("dist/client.js", result.code)
if (result.map) await Bun.write("dist/client.js.map", result.map)
```

Bun resolves imports, passes selected components to Solid's compiler, and handles linking, tree shaking, and minification. The helper returns the emitted module directly. No additional build dependency is required.

The helper accepts `sourceRoots`, `packages`, and `hydratable` with the [plugin defaults](internals.md#factory). The map defaults to off and contains original source when enabled. Publish it only when appropriate. The helper rejects separate stylesheets, chunks, and other assets. Use `Bun.build` for those outputs or [buildApplication](application.md) for coordinated deployments. The [comparison](comparison.md#find-the-extra-javascript) measures the script this helper returns.

## Observe the result

For the separate application, start the build and server from its directory.

```sh
bun run build.ts
```

Open the printed URL. Inspect the button after each interaction.

| Action | Visible text | Button property |
| --- | --- | --- |
| Load the page | `Reserve · 2 left` | `disabled === false` |
| Click once | `Reserve · 1 left` | `disabled === false` |
| Click again | `Reserve · 0 left` | `disabled === true` |
| Try another click | `Reserve · 0 left` | Still disabled |

Press `Ctrl+C` to stop the server. Change only `capacity` to `1`, rerun the command, and reload. One click should now disable the button. The plugin checks the ordinary TypeScript dependency for server directives and leaves its value and type syntax to Bun.

This example builds once and serves static responses. Editing a file alone will leave the browser unchanged. See [Watch mode and HMR](hmr.md) for the additional work an updating development server must do.

## Locate the first failure

| Symptom | First observation | Next action |
| --- | --- | --- |
| The first selected file produces `[solid:binding]` | Check the named binding, host platform, installed optional packages, and any `SOLID_COMPILER_NATIVE` override. | Verify the [compiler's installation requirements](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/compiler/README.md#installation) for this host. The [binding test](../tests/server.test.ts) demonstrates how a bad override stops startup. |
| Bun reports a JSX runtime import or an unexpected JSX token | Check whether both `client.tsx` and `SeatPicker.tsx` reached the hook. | Start the build file with `bun run build.ts`. A separate CLI bundle does not execute its plugin registration. |
| HTML arrives but no button appears | Check the status and content type of `/client.js`, then the first browser exception. | Match the route to `dist/client.js`, check the mount point, and verify the [browser runtime](architecture.md#follow-the-runtime-imports). |
| The button renders but stays at two | Check whether the handler fires and whether the JSX reads the signal. | Compare the [snapshot counterexample](design-decisions.md#the-first-frame-can-be-right) before changing the server. |
