# Compare Bun and Vite on the same Solid application

[Overview](../README.md) · [Bun workloads](performance.md) · [Inspect a reactive update](hmr.md#inspect-a-reactive-update)

Does a smaller script still update the original button, keep the route mounted, and notify another viewer? Start with the browser contracts. Then measure the amount of JavaScript, time to interaction, and cost of changing one component.

## Prepare the toolchain

Use the checkout root. Install the [reference Bun build](upstream-testing.md#reference-versions), [fnm](https://github.com/Schniz/fnm), and the pinned Node distribution. The Node pin is a prerelease. Treat measurements as specific to those builds.

```sh
fnm install 27.0.0-alpha.0.4.0
bun install --frozen-lockfile
bunx playwright install chromium
bun run test:compare:chromium
```

On macOS, use `bun run test:compare` to launch Playwright Chromium and Bun WebView with WebKit in parallel. Both must pass. The [tests](../browser/compare.test.ts) verify real browser updates, SSR node identity, navigation, live data, diagnostics, and all three HTTP adapters without starting a performance run.

The [toolchain check](../tests/performance/toolchain.ts) resolves the selected Node through `fnm` when available. Otherwise, it checks the executable on `PATH`. It runs npm with that same Node executable, rejects a Bun alias, checks npm `12.2.3` and the Bun revision, and checks the actual packages against [package.json](../package.json). Vite `8.4.4` runs [@solidjs/vite-plugin](https://github.com/solidjs/solid-vite-plugin) `3.0.1` under Node. The two builders share `@solidjs/compiler` `2.0.4`, Solid, Web, and Signals `2.0.5`, and Router `2.0.1`.

Vite and its Solid plugin are development dependencies for the [reference build](../tests/performance/vite.ts) and comparison tests. The [attribution analysis](../tests/performance/attribution.ts) also uses Vite's parser to inspect existing source maps. Vite brings Rolldown into the development lockfile. The [production dependency test](../tests/build.test.ts) checks the published entry points, package metadata, and example build for imports of either tool.

## Choose one comparison

Run on a quiet machine. The example writes a new JSON file. The [runner](../tests/performance/run.ts) keeps progress on stderr and refuses to overwrite a file.

```sh
bun run bench:compare:build --runs 7 --output .cache/performance/graphs-before.json
```

| Command | Question | Where to look |
| --- | --- | --- |
| `bun run bench:compare:build` | How do Bun and Vite compare on build time and transfer size? | `graph.32.bun.br`, `graph.32.vite.br`, `evidence["graph.32"]`, and `office.*` |
| `bun run bench:compare:http` | How fast do the complete hosts respond? What changes with only the HTTP adapter? | `bun.*` and `vite.*` for deployments, then `fetch.*`, `bunHttp.*`, and `nodeHttp.*` for the same artifact |
| `bun run bench:compare:chromium` | How fast does the first click update the page in Chromium? | `chromium.bun.clickToUpdate` and `chromium.vite.clickToUpdate` |
| `bun run bench:compare:webview` | How does WebKit on macOS handle the same page? | `webview.*` |
| `bun run bench:compare:browser` | How do both engines handle fresh loads and edits? | Separate browser series from one concurrent run |
| `bun run bench:compare:install` | How much does each package manager do on clean and existing installations? | `application.*`, `monorepo.*`, and the package differences in `evidence` |
| `bun run bench:compare` | How do all of those measurements compare in one report? | Builds, HTTP, and installs run sequentially, followed by both browsers in parallel. This requires macOS. |

The default is one warmup followed by seven measured iterations. Omit `--output` to write JSON to stdout. A missing runtime, unsupported browser, failed build, or incorrect application result aborts the run. A completed report can still exit with status 1 for a size budget violation or a baseline regression.

## Find the extra JavaScript

The [graph generator](../tests/performance/build.ts) uses [the same schedule](../tests/schedule.ts) for 1, 32, 128, and 512 components. Each graph has a single mount entry. The [Bun target](../tests/performance/bun-target.ts) and [Vite target](../tests/performance/vite.ts) take turns building those exact files. Bun runs the same [buildBrowserScript](getting-started.md#optimize-a-single-script) helper that the seat picker uses. Build times include starting a fresh process, loading the compiler, minifying, and writing output. The complete routed office compares the two hosts with their own splitting, packaging, and precompression.

```text
Shared mount entry and components
          │
          ├── buildBrowserScript ───────────▶ bun  ──┐
          └── Vite + Solid native compiler ─▶ vite ──┤
                                               ┌─────┘
                                               │
                ┌──────────────────────────────┴─────────────────────────┐
                ▼                                                        ▼
      Count deployed bytes                                   Rebuild with external maps
      gzip and Brotli per file                               Verify executable bytes
                │                                                        │
                ▼                                                        ▼
       Per-graph transfer budget                             Module and export spans
```

Look at `metrics` for identity, gzip, and Brotli bytes across all public JavaScript files. The [same encoder](../src/assets.ts) compresses each file independently at Bun's gzip default and Brotli quality 5. CSS, source maps, and the private server stay outside the JavaScript total. The office total includes lazy pages a particular visit may never request.

`exceeded` lists every single-script graph and encoding where Bun's output exceeds Vite's. Each graph must meet both the gzip and Brotli targets. One oversized result makes the command exit with status 1 after saving the report. Build comparisons use workload protocol 3, so comparisons against reports that included another minifier require a fresh baseline.

For each graph the [investigation](../tests/performance/bundles.ts) also builds two controls outside the timing window. The difference tables subtract the second configuration from the first. Positive entries mean additional bytes.

| Evidence field | First configuration | Second configuration |
| --- | --- | --- |
| `vsVite` | Native Bun | Production Vite |
| `restructuring` | Native Bun | Bun with ordinary `minify: true` |
| `treeShaking` | Native Bun | Bun with `treeShaking: false` and the same restructuring settings |

Start with `byModule`. Find the same module in `byExport` and inspect its `retained` list in the corresponding build. The [attribution code](../tests/performance/attribution.ts) decodes mappings, measures UTF-8 spans between generated columns, and finds the original declaration in the syntax tree. Local aliases share one byte count. A defining module receives credit even when a barrel re-exports the name. A declaration in `withoutSpan` has no mapped output of its own. Inlining or a missing mapping can have the same effect as removal.

Each module's `#<other>` entry accounts for statements outside the mapped export declarations. Non-Solid inputs use `<application>`, and glue without a source stays in `unmapped`. Compression shares context across statements, so only the whole file has a compressed size. A map-only debug ID is excluded. Any other change to the executable invalidates the attribution.

### Where the bundles differ

The following reference run used the pinned stack above, Bun revision `a04efd85d`, Linux x64, and an Intel Core i9-13900H with 16 visible threads. Build times are medians of seven fresh processes after one warmup. Sizes count the final script once. The [browser tests](../browser/compare.test.ts) exercise both outputs at every listed graph size.

| Components | Bun build | Vite build | Bun Brotli | Vite Brotli | Bun gzip | Vite gzip |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 56.9 ms | 343.7 ms | 13,724 B | 11,558 B | 14,116 B | 11,856 B |
| 32 | 57.3 ms | 304.6 ms | 16,638 B | 14,466 B | 17,225 B | 14,940 B |
| 128 | 84.7 ms | 421.9 ms | 18,319 B | 16,392 B | 19,658 B | 17,470 B |
| 512 | 149.5 ms | 591.1 ms | 24,052 B | 21,906 B | 28,865 B | 26,635 B |

The one-component script exposed the main difference. Native Bun produced 34,058 bytes and Vite produced 29,145. Of the 4,913 extra bytes, the source maps attributed 3,184 to `@solidjs/signals/dist/prod/core/core.js` and 1,152 to `scheduler.js`. Two large contributors in `core.js` were `recompute` at 1,013 extra bytes and `read` at 693.

The scheduler initializes optional hooks to `null`. Only a module that installs the corresponding feature assigns a function. The Bun output retains guarded calls even where the installer has been removed. The native restructuring pass saved 444 Brotli bytes on the one-component graph compared with ordinary Bun minification. The remaining gap was 2,166 Brotli bytes.

The size check failed on both encodings for all four graphs. The routed application is a separate workload. Its seven-run build medians were 146.0 ms for Bun and 1,573.8 ms for Vite. All public JavaScript files together occupied 55,951 Brotli bytes on Bun and 50,647 on Vite.

## Separate deployment effects from HTTP costs

Both [applications](../tests/performance/targets.ts) use the same page scanner, [HTML shell](../src/document.ts), client entry, route preloads, inventory, and server operations. The Bun coordinator builds an embedded server artifact. Vite's start mode builds its own client manifest, dispatcher, and Node listener. Each host reads the function IDs from its own build.

```text
Office sources ──┬── Bun coordinator ───▶ Bun.serve with public assets
                 │
                 └── Vite start ────────▶ Node listener with public assets
                          │
                          └── same server.js ──┬── Bun.serve               fetch
                                              ├── Bun node:http           bunHttp
                                              └── Node node:http          nodeHttp
```

The [HTTP workload](../tests/performance/http.ts) issues requests to `/` and `/seats` singly and in bursts of 16. Each response must contain the expected page and client script. Measurements include the first body byte, full body delivery, and batch throughput. Both production deployments also answer a query, process a form mutation, and deliver the changed count to two live readers. The adapter comparison disables static lookup on both HTTP listeners, starts fresh processes, and leaves the Vite server bundle unchanged. Comparing `bunHttp` to `nodeHttp` holds the request adapter fixed. Comparing `fetch` to `bunHttp` holds the runtime fixed.

The [reference configuration](#where-the-bundles-differ) produced these loopback measurements for `/seats`. Each row covers seven individual requests or seven batches after a warmup. Throughput is the median of whole batches. Only the last three rows isolate the HTTP layer.

| Deployment or adapter | Single request completion | Completion at 16 concurrent requests | Requests per second at 16 |
| --- | ---: | ---: | ---: |
| Bun office | 0.73 ms | 6.39 ms | 2,371 |
| Vite office on Node | 1.91 ms | 17.36 ms | 838 |
| Shared handler on `Bun.serve` | 0.81 ms | 8.84 ms | 1,690 |
| Shared handler on Bun `node:http` | 1.04 ms | 12.19 ms | 1,178 |
| Shared handler on Node `node:http` | 1.38 ms | 21.19 ms | 709 |

For the complete Bun and Vite deployments, respectively, query medians were 0.15 and 0.95 ms. Reservation responses took 0.30 and 1.13 ms. Both live readers saw the new count after 0.34 and 1.20 ms. The host processes started with independent in-memory inventories. These numbers exclude network distance and database latency.

## Interpret browser costs

The [browser workload](../tests/performance/browser.ts) instruments a private copy of the same client for each build. Read the [navigation and hydration definitions](performance.md#read-the-browser-timings) alongside these measurements.

| Metric | Start and end |
| --- | --- |
| `scriptEvaluation` | First evaluation marker in an imported module through the start of hydration. This interval covers synchronous startup work, including module initialization. It excludes earlier parsing and later lazy module work. |
| `hydration` | Start of hydration to Solid's `onHydrationEnd`. Losing the server-rendered button fails the sample. |
| `clickToUpdate` | Trusted click to the updated live count and submission list on the original page. |
| `usedJSHeap` | Chromium's `Runtime.getHeapUsage` after the first interaction. |
| `rendererRSS` | Resident bytes from `ps` for the single new WebKit WebContent process after the first interaction. Run on an otherwise idle macOS desktop. An ambiguous or reused process fails the observation. |

Compare each memory metric across the two builds within one engine. Renderer RSS includes native allocations and is a different quantity from JavaScript heap usage. Browser timer resolution can round short durations to zero.

For HMR the [shared generator](../tests/performance/browser.ts) edits `picker0.tsx` once per observation. It leaves 60 ms between updates on both hosts, outside the timed interval, to avoid Vite's 50 ms window for coalescing changes to the same file. Both development hosts must have compiled every picker, recompile the edited leaf, display its new label, and preserve the original sibling input and reactive output. `writeToDOM` includes the driver round trip. `invalidated` counts picker transforms. Only Bun reports its loader's own `compile` duration. The [tooling tests](hmr.md#inspect-a-reactive-update) exercise inspection separately.

The same Linux host ran seven observations in Playwright Chromium `161.0.8219.4`. These timings use the two complete deployments. Compare WebKit separately on macOS.

| Chromium median | Bun | Vite with Node |
| --- | ---: | ---: |
| Initial script evaluation interval | 1.8 ms | 0.6 ms |
| Hydration itself | 15.9 ms | 15.2 ms |
| Navigation to hydration completion | 41.9 ms | 54.6 ms |
| First click to DOM update | 16.3 ms | 16.1 ms |
| Used JavaScript heap after the click | 3,399,068 B | 3,347,720 B |
| Edit to DOM, 1 component | 3.74 ms | 8.05 ms |
| Edit to DOM, 32 components | 4.66 ms | 10.88 ms |
| Edit to DOM, 128 components | 3.93 ms | 18.11 ms |
| Edit to DOM, 512 components | 3.77 ms | 26.08 ms |

Both hosts transformed one picker per edit. The lower navigation-to-hydration median on Bun includes the time before hydration begins. The two hydration durations themselves were within 1 ms. The slowest first click took 47.7 ms on Bun and 17.1 ms on Vite. Seven samples give limited evidence about tails.

## Compare installation work

The [installation workload](../tests/performance/installs.ts) generates a Solid application with test and lint tooling and a 24-package workspace with linked local packages, documentation tooling, and several test environments. npm resolves the initial lock. Bun imports that resolution into its native lock. The warmup populates each package manager's usual cache. Measured installs run offline with lifecycle scripts disabled.

Each clean install starts with manifests, the manager's lockfile, and no `node_modules`. npm uses `ci`. Bun uses `install --frozen-lockfile`. The existing installation immediately runs `install` again, with the lock still frozen for Bun. The runner checks that neither lock changes and walks actual installed packages after each command. Compare distinct package versions and the `onlyBun` and `onlyNpm` lists. Different optional packages and peer resolutions can change the work even when direct pins agree. Network acquisition, initial resolution, and lifecycle scripts fall outside this comparison.

The reference run found the same set of 207 package versions in the application and 440 in the monorepo with both managers. These medians describe local cache and filesystem behavior.

| Workload | Bun | npm |
| --- | ---: | ---: |
| Clean application | 53.6 ms | 3,088.0 ms |
| Existing application | 5.6 ms | 588.9 ms |
| Clean monorepo | 71.5 ms | 4,936.7 ms |
| Existing monorepo | 9.7 ms | 847.8 ms |

## Preserve a baseline across upgrades

Keep the first report. After changing a package pin and lockfile or updating an executable pin in [toolchain.ts](../tests/performance/toolchain.ts), run the same suite and sample count on the same host.

```sh
bun run bench:compare:build --runs 7 --baseline .cache/performance/graphs-before.json --output .cache/performance/graphs-after.json --tolerance 20
```

[Comparison reports](../tests/performance/measure.ts) retain raw observations, median, p95, CPU identity, application fingerprint, tool versions, and lockfile digest. Each `relativeTo` series divides corresponding observations, reversing throughput so that a larger ratio always means a higher relative cost. A ratio of 1 means parity. Inspect the individual observations as well as their ratios.

The [baseline rules](performance.md) check the previous summaries and compare the medians. Schema 2 also requires the tool identities and matching workload fingerprints. Installation comparisons include the resolved package sets in their fingerprints. If those sets change, keep both reports as separate workloads. The latest report records previous tool versions when comparison succeeds. A new baseline always needs a fresh filename.
