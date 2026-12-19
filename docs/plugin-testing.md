# Testing the plugin through Bun

[Overview](../README.md) · [Architecture](architecture.md) · [Upstream fixtures](upstream-testing.md) · [Watch mode](hmr.md)

Run these commands from the checkout. The first test command needs Bun and the package dependencies. For browser tests, install the matching Chromium build once if it is missing.

```sh
bun install --frozen-lockfile
bun test
bunx playwright install chromium
bun run test:chromium
```

Use `bun test --coverage` for the plugin's source coverage. The [test configuration](../bunfig.toml) excludes test helpers, generated application bundles imported through `blob:` URLs, dependencies, and the example. The browser suite runs separately and measures the behavior of the finished applications. [Type checking and linting](linting.md#check-the-checkout) cover both test projects.

## Run both browser engines

Use a macOS host with [Bun WebView's WebKit backend](https://bun.com/docs/runtime/webview#backends), a compatible Bake-capable Bun canary, and the matching Playwright Chromium installation. Run `bun run test:browser`. The command launches two independent processes in parallel and lets both finish even if one fails. The combined result requires both to pass.

```text
                    bun run test:browser
                             │
            ┌────────────────┴────────────────┐
            ▼                                 ▼
     test:chromium                       test:webview
     Playwright                          Bun.WebView
     Chromium and V8                     WebKit and JavaScriptCore
            │                                 │
            └───────── shared scenarios ───────┘
                    separate ports and copies
```

| Command | Contract |
| --- | --- |
| `bun run test:chromium` | Run [Playwright](../browser/app.test.ts), including request interception, exception stacks, browser errors, and a held mutation response. |
| `bun run test:webview` | Request [WebKit explicitly](../browser/webview.test.ts) and verify its user agent before running the shared behavior. A host without that backend fails this suite. |
| `bun run test:browser` | Run both processes concurrently. A Chromium-only result cannot establish WebKit behavior. |
| `bun run test:compare` | Run the [Bun and Vite contracts](../browser/compare.test.ts) in both engines in parallel with the [pinned Node toolchain](comparison.md#prepare-the-toolchain). Use `test:compare:chromium` or `test:compare:webview` for a single engine. |
| `bun test tests/runtime.test.ts` | Render directly in Bun using a preload and the test DOM. This checks a different module loader. |
| `bun run test:native` | Build the optional Linux addon and compare its results and timings to ordinary builds. |
| `bun run bench:browser` | Use the [same browser drivers](../browser/drivers.ts) to measure loading, hydration, submissions, and incremental edits concurrently. |

The [shared scenarios](../browser/behavior.ts) cover mounting and disposal, the original SSR node, delayed content, edits during hydration, repeated component edits, standalone server functions, two live reservations, route membership changes, Bake rebuilding, and both executable modes. Both drivers also run the [TSRX and ReactiveScript cases](../browser/formats.ts). They use the browser's own DOM operations and wait for observable results. On Linux the WebView Chrome backend would exercise Chromium again. Keep `backend: "webkit"` and run the two-engine command on macOS. Running Bun's test runner in JavaScriptCore alone does not tell you which engine ran the page.

Playwright adds checks that depend on its network and debugging APIs. For example, it can withhold the hydration script and inspect the parsed button. Both engines can compare the current button with a reference saved in the document before the client module ran. Keep both observations when changing the test drivers.

## Start with the claim

What could be broken while the test still passes? Start with the cheapest test that distinguishes the good and broken cases. Move outward whenever a claim crosses another boundary.

| Claim | Minimum useful observation | An easier check that misses the failure |
| --- | --- | --- |
| The plugin selects the right source | Inspect decisions for adjacent paths, packages, namespaces, and suffixes. | A regex matches `SeatPicker.tsx`. |
| The compiler sees the original JSX | Observe typed component source at the transform boundary and inspect the returned loader. | The output string is nonempty. |
| Bun runs the plugin on transitive imports | Build a real importing entry with the factory and execute the emitted artifact. | Invoke a captured callback directly. |
| Both reactive bindings work | A browser updates text and disables the same button. | The initial HTML matches a snapshot. |
| An existing page hydrates | Compare a saved server node with the active node after attachment, then click it. | A fresh client mount displays identical markup. |
| A file edit reaches a running browser | Edit the real input, observe a new revision, and inspect the UI without manually refreshing. | Call the rebuild function or search the output for `accept`. |
| A diagnostic is actionable | Observe the failed build, authored filename, relevant cause, and recovery on the next build. | A transform throws some exception. |

## Find a failing case

Use the smallest suite that crosses the boundary in question. For example, run `bun test tests/build.test.ts` for a resolution failure, or `bun run test:chromium --test-name-pattern hydration` for an attachment failure.

```text
example/                      One application for manual use and automation
tests/
├── project.ts                 Private copies, artifact imports, and process cleanup
├── selection.test.ts          Options, roots, links, and package ownership
├── transform.test.ts          Original source, loaders, and development labels
├── build.test.ts              Loader chaining, graph inputs, and recovery
├── maps.test.ts               Final mappings, original content, and minified server exceptions
├── directives.test.ts         Proxy isolation, registration IDs, and failed pairs
├── runtime.test.ts            Loader order, DOM execution, import identity, and runtime edits
├── tooling.test.ts            Formatter output and type-aware lint diagnostics
├── application.test.ts        Streaming, request isolation, routes, assets, and graph disposal
├── assets.test.ts             Raw negotiated bytes, variants, and validators
├── performance.test.ts        Regression detection and report preservation
├── performance/               Application and browser benchmarks
├── server.test.ts             Fresh Bun process and HTTP responses
└── formats.test.ts            TSRX styles and ReactiveScript programs
browser/
├── behavior.ts                Scenarios shared across independent engines
├── drivers.ts                 Browser contexts, native input, errors, and cleanup
├── formats.ts                 Scoped styles, style-only edits, and program hydration
├── view.ts                    Browser actions and observable DOM conditions
├── app.test.ts                Playwright, browser errors, transport, and hydration controls
└── webview.test.ts            WebKit identity and shared scenarios
native/
└── bridge.test.ts             Rust compiler parity and build measurements
```

[The test helper](../tests/project.ts) creates a fresh project under `tests/`, where the package and its dependencies resolve normally. The browser and server checks copy [the example](../example/src/SeatPicker.tsx) without its output directory. An older bundle cannot satisfy a new run. Reusing the running example matters because a hand-written fixture without `import { capacity }` would quietly stop testing the transitive edge.

## Exercise the load contract

The [selection tests](../tests/selection.test.ts) pass a request and frozen settings to the [selection function](internals.md#select-a-file). They include a sibling named `src-old`, a link to an external workspace, an explicitly included scoped dependency, and a dependency nested below an allowed root. They exercise `sourceRoots: []` and `packages: []` independently.

The [integration build](../tests/build.test.ts) registers a second loader after the Solid plugin. It returns `42` for an excluded JSX file. The entry observes that value. Malformed JSX in an owned file must fail without invoking the second loader for that file. This pair distinguishes intentional delegation from swallowing an error.

For `.tsx`, keep an explicit generic or type annotation in the fixture. For `.jsx`, use plain JavaScript. Verify the returned loader for both, then have Bun parse the actual result. Add a missing `./seats` import as a separate error. A resolution failure after transformation should identify the importing component and the missing dependency.

## Keep builds independent

Use one component containing a dynamic read, an event handler, and a type annotation. Build it under each configuration without modifying the source.

| Build | First observable result | Case that should expose stale state |
| --- | --- | --- |
| Browser, empty root | `render` creates a live button. | Run after an SSR build of the same file. |
| Server, hydratable | Executing the artifact yields HTML in Bun without a DOM. | Run concurrently with a browser build. |
| Browser, hydratable | `hydrate` reuses the original button. | First compile the same source for client-only mounting. |
| Development | Inspect a diagnostic or source label present for this fixture. | Build again with production settings and check that the development-only detail is absent. |

Use disjoint output directories. Start both targets together, capture each result, then reverse the order for a sequential control. The two jobs must not share a mutable `generate` option. Exercise a failed build followed by a valid one at the same path. Read the outputs from the successful invocation so yesterday's files cannot satisfy a failed build.

When using `throw: false` on [`Bun.build`](https://bun.com/docs/bundler), inspect `success` and `logs`. With the default throwing behavior, inspect the rejection. A completed promise with a failed build cannot authorize loading its expected output file.

## Check the live component

A real browser can check native button behavior, module loading, and document identity together. The following is a manual browser-console probe for the empty-root page. Run it immediately after a fresh load, then use the visible button for the interactions.

```js
const first = document.querySelector("#root button")
if (!(first instanceof HTMLButtonElement)) throw new Error("Expected a seat button")
```

After each click, inspect the following expression in the same console. Wait for the rendered state before issuing the next click.

```js
({
  sameButton: first === document.querySelector("#root button"),
  connected: first.isConnected,
  text: first.textContent.trim(),
  disabled: first.disabled,
})
```

Expect the [three frames](getting-started.md#observe-the-result) in order with both identity checks true. A test for disabled controls should use a real browser interaction or the native button's `click()`. Dispatching a synthetic event directly can bypass the behavior the disabled control is supposed to enforce.

For a controlled in-page unit test, Solid's [`flush()`](https://docs.solidjs.com/reference/solid-js/reactivity/flush/) can drain queued updates. It must belong to the same browser runtime as the component. An external Bun test process cannot flush a browser's reactive queue. In end-to-end tests wait on observable state with a bounded deadline.

## Prove node reuse

1. Build the [server and browser entries](ssr.md) from the same fixture. Serve the HTTP response and hold the request for `/hydrate.js`.
2. Inspect the response text and the parsed DOM independently. Save the original button reference inside the page before releasing the client asset.
3. Allow the module to load. Capture application errors, hydration diagnostics, root child count, and button identity.
4. Click the original button. Require a visible decrement on that node and exactly one seat button in the document.
5. As a negative control, replace the contents of the root and mount a new picker. Text and click assertions can still pass. The identity assertion must fail.

A second control changes the client's initial capacity only. The server button initially shows two seats. The test supplies a separate hydrating bundle built with one seat. The browser keeps the button, yet the first click disables it. Track this [difference in starting state](ssr.md#observe-the-boundary) independently of compiler warnings.

## Test an edit through the host

The [Chromium suite](../browser/app.test.ts) starts the [HTML development host](hmr.md#make-the-development-server-own-the-graph) against a private fixture copy. It reserves a seat and writes a new label, then waits for a document navigation and a reset count. It introduces `on:click`, waits for the actual server diagnostic, repairs the source with a distinct label, and clicks again. No step calls the plugin's loader or reloads the page manually.

With `--refresh`, the same host must preserve a sibling signal and the original input through ten edits. After each edit the test checks one reservation and one live component owner. Removing an exported component must navigate. A separate case holds a real hydration boundary, waits for the new module to evaluate, and checks that the existing button survives until release. See [state and identity checks](hmr.md#distinguish-a-reload-from-a-replacement). Never manually invoke a callback in a test intended to prove that the host dispatched it.

### When a test stops halfway

| Last confirmed observation | Inspect next |
| --- | --- |
| Input changed, no build | Host ownership, graph membership, and whether the watched path matches the edited copy |
| Build failed | First compiler or resolution error for that revision |
| Build succeeded, browser unchanged | Requested URL, delivery connection, HTTP cache, and build identity |
| Page updated, handler fires twice | Disposal of the replaced root and listener ownership |
| First run passes, second run sees the previous result | Reused module identity, output path, cached imports, and process-wide plugin registration |

## Isolation and cleanup

Pure option and selection tests can run concurrently. Builds can overlap when their inputs, output paths, and state are independent. Give each server its own available port and each browser run its own context. Isolate [runtime registration](runtime.md) in a fresh process. Conversely, the [server function](server-functions.md) test needs two independent browser contexts sharing one server process. Separate processes could never demonstrate a shared counter.

On success, failure, or timeout, release held requests, dispose mounted roots while their page exists, close browser contexts, stop servers and child processes, and remove only test-owned fixture copies after all writers exit. Report a cleanup failure alongside the original failure. A green assertion with a leaked server is an incomplete run.
