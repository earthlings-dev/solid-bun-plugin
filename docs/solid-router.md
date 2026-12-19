# Solid Router and dependency JSX

[Overview](../README.md) · [File selection](internals.md#select-a-file) · [Server rendering](ssr.md) · [Upstream fixtures](upstream-testing.md)

Run `bun run example:router` and open `/seats` directly. Follow Home, then use Back to return to the [seat picker](getting-started.md). This small application exercises Solid JSX inside a dependency and the server's choice of route for each request.

## Follow the package export

The [`@solidjs/router` 2.0.1 manifest](https://github.com/solidjs/solid-router/blob/7347290a64408d8abe1c4c12d35c74ce0625dd7a/package.json) offers two representations at the package root. The `solid` condition selects source with JSX. The default selects a prebuilt file. The [package build](https://github.com/solidjs/solid-router/blob/7347290a64408d8abe1c4c12d35c74ce0625dd7a/rollup.config.js) describes the latter as a fallback.

The published source branch contains this path. Follow the imports all the way to the components.

```text
import { createRouter } from "@solidjs/router"
    │
    ├── default ──▶ dist/index.js                   prebuilt fallback
    │
    └── solid ────▶ dist/index.jsx                  Solid loader
                         │
                         ▼
                    dist/routers/index.js           Bun loader
                         │
                         ▼
                    dist/routers/factory.jsx        Solid loader
                         │
                         ▼
                    dist/routers/components.jsx     Solid loader
```

The first `.jsx` file mostly re-exports symbols. A test that only records this first hit could still miss the JSX in the factory. The intermediate `.js` file is ordinary JavaScript. Let Bun traverse it, then apply the same Solid transform to the later `.jsx` files.

## Coordinate two decisions

The application chooses the `solid` condition in [Bun's build configuration](https://bun.com/docs/bundler). The plugin independently checks whether the dependency is in `packages`. These choices solve different problems.

| Export selection | Package selected for compilation? | Consequence |
| --- | --- | --- |
| Default | No | The fallback can load without testing the source integration. |
| Default | Yes | The loader still has no router JSX to transform at the root. |
| `solid` | No | Bun can reach raw router JSX that the application-only loader skips. Another transform may claim it or the build may fail. |
| `solid` | Yes | The plugin can compile both the application and the router for the same renderer. Inspect the graph and run the result. |

For an empty-root browser build, mount the `App` below in `src/client.tsx`. Add both choices to the build.

```ts
import { solid } from "@earthlings/solid-bun-plugin"

await Bun.build({
  entrypoints: ["./src/client.tsx"],
  outdir: "./dist",
  target: "browser",
  conditions: ["browser", "solid"],
  plugins: [solid({ generate: "dom", packages: ["@solidjs/router"] })],
})
```

For a hydrated pair, keep the package selection and `solid` condition in both builds. Select `browser` with `generate: "dom"` on the client and `node` with `generate: "ssr"` on the Bun server. Set `hydratable: true` in both. Keep any other required application conditions consistent. Enabling `solid` can also change the selected exports of other packages. Review those entries before claiming compatibility.

## Put the picker behind a route

The [example application](../example/src/App.tsx) uses the [Solid Router 2 API](https://github.com/solidjs/solid-router/tree/7347290a64408d8abe1c4c12d35c74ce0625dd7a#getting-started). In a separate app, run `bun add --exact @solidjs/router@2.0.1`. Share the route table between requests. Each router mount owns its current location.

```tsx
import { createRouter } from "@solidjs/router"
import { SeatPicker } from "./SeatPicker"

const Router = createRouter({
  routes: [
    { path: "/", component: () => <h1>Box office</h1> },
    { path: "/seats", component: SeatPicker },
  ],
})

export function App(props: { url?: string }) {
  return (
    <Router {...props}>
      {page => (
        <>
          <nav>
            <a href="/">Home</a>
            <a href="/seats">Seats</a>
          </nav>
          {page.children}
        </>
      )}
    </Router>
  )
}
```

Replace `<SeatPicker />` at the root with `<App />` in the browser. In a server render without a request event, pass `<App url={request.url} />`. The [router factory](https://github.com/solidjs/solid-router/blob/7347290a64408d8abe1c4c12d35c74ce0625dd7a/src/routers/factory.tsx#L439-L453) gives an active request event precedence over the fallback URL. The browser reads its history. Use the same visible URL for the first render on both sides.

The HTTP host needs to serve both `/` and `/seats`. Keep asset routes separate. Returning the HTML shell for a missing JavaScript bundle converts a useful 404 into a confusing module error.

The [paired build](../example/ssr.ts) uses [`routes.tsx`](../example/src/routes.tsx) on the server and [`router.tsx`](../example/src/router.tsx) in the browser. It serves the resulting `router.js` artifact at `/hydrate.js` so both examples share an HTML shell.

## Check the behavior a fallback could hide

[The graph test](../tests/build.test.ts) observes the load of `index.jsx` before tree shaking and checks the linked inputs for `routers/index.js`, `factory.jsx`, and `components.jsx`. Bun can omit a file containing only re-exports from the final input list. The default-condition control instead reaches `dist/index.js`. [The browser test](../browser/app.test.ts) checks the resulting behavior.

1. Load `/seats` directly. Check that the button is present and the Seats anchor has `aria-current="page"`. For SSR, inspect the HTTP response before the browser executes the bundle.
2. Save a reference to the navigation element. Click Home and wait for the heading. Check the URL, the same navigation node, and the transfer of `aria-current` to Home.
3. Use Back. Wait for the picker and verify its button still responds. A new picker mount can start at the initial capacity. History navigation alone promises no persistence of component-local state.
4. In a second browser context, load `/` while the first context visits `/seats`. Each request must receive its own matched view.

A page reload can produce the right address and heading. Persistent layout identity distinguishes that outcome from client navigation. The [anchor claim tests](https://github.com/solidjs/solid-router/blob/7347290a64408d8abe1c4c12d35c74ce0625dd7a/test/claims.spec.tsx) exercise the separate cooperation between emitted element claims, the web runtime, and the router's handling of active links. Check both behaviors.

The [server-function example](server-functions.md) exposes a request handler independently of this router. Route discovery, navigation after a submission, and revalidation require application policy. Selecting the router's JSX package alone leaves those decisions with the application.

The [integrated office](application.md#follow-a-reservation) uses the same router for page matching and single-flight data collection. Run `bun run example:full` for that path. Its [file-based definitions](application.md#declare-pages-once) include a route preload, an action, and a live query. The simpler `example:router` keeps its two explicit routes as a control for dependency compilation.
