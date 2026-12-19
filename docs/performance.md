# Measure the application across builds and upgrades

[Overview](../README.md) · [Hosting](application.md) · [Native compiler](native.md) · [Browser setup](plugin-testing.md#run-both-browser-engines)

How much JavaScript does a visitor receive when the server supports Brotli? Run the following from the checkout with the [reference toolchain](upstream-testing.md#reference-versions). Choose an unused report name.

```sh
bun install --frozen-lockfile
bun run bench --suite build --output .cache/performance/build-before.json
```

Open the report and compare `unoptimized.entry.identity`, `production.entry.identity`, and `production.entry.br` under `metrics`. The first comparison measures the change from minification. The next shows how many bytes Brotli saves on the minified entry. Check `production.build` to see the cost of building and embedding the representations. The host keeps the original when compression increases the size.

## Choose a workload

| Command | What it runs |
| --- | --- |
| `bun run bench` | The build, stream, live, and revision workloads in sequence. |
| `bun run bench --suite build` | The example's optimized and unoptimized builds, public payload sizes, and complete application rebuilds. |
| `bun run bench:native` | Build the [Linux x64 addon](native.md#build-and-use-the-addon), then alternate ordinary and native coordinated builds. |
| `bun run bench:chromium` | Playwright Chromium with fresh contexts. Install the matching browser with `bunx playwright install chromium`. |
| `bun run bench:webview` | Bun WebView with `backend: "webkit"` on macOS. |
| `bun run bench:browser` | Run both browser workloads in parallel on the same macOS host, with separate applications and ports. Both must succeed. |
| `bun run bench --suite stream` | Concurrent HTTP renders held open after the shell, followed by a separate cancellation batch. |
| `bun run bench --suite live` | Concurrent bookings, subscription setup, and updates to all connected readers. |
| `bun run bench --suite revisions` | Repeated `Bun.ModuleGraph` replacements with a pending response, a new registration, and a drain check at every step. |
| `bun run bench:compare` | [Bun and Vite on the same inputs](comparison.md), including browser bundles, the production office, HTTP adapters, package managers, and both browser engines. |

The [runner](../tests/performance/run.ts) writes progress and elapsed time to stderr. Omit `--output` for JSON on stdout. Each report records the workload, host architecture, CPU model, thread count, Bun revision, pinned package versions, and available browser user agents. Keep version control revisions and lockfile identities alongside your reports when evaluating an upgrade.

Most timed loops have one warmup followed by seven observations or batches. Use `--runs 15` for more repetitions. Asset sizes come from the warmup builds. Each `allAssets` value sums the selected representation of every emitted public file once, including lazy routes. A visitor to one page may fetch only a subset. The [HTTP tests](../tests/assets.test.ts) also validate the host's response headers and the bytes returned over a real connection.

The build benchmark resolves the example from the checkout root. The executable commands build from `example/`. Relative module names and server-function IDs can therefore differ, which can change hashes and byte counts. Compare reports from the same command. For an exact deployment measurement, inspect the [executable's](executables.md) own `/seats` document and request the hashed script it names.

## Measure a component edit

The [build workload](../tests/performance/build.ts) adds 1, 32, or 128 linked components to the example. The [shared input generator](../tests/schedule.ts) includes signals, buttons, conditional sections, and lists. Each iteration changes the first picker's label on disk.

```text
Same edit in an isolated application
    ├── buildApplication ──▶ browser + server + assets ──▶ load and check SSR
    │                      ↑ end of build timing
    └── HTML watcher ──▶ onLoad ──▶ HMR ──▶ updated button in the same document
                         └────┘                ↑ end of writeToDOM timing
                         compile
```

`build.128.ordinary` measures a full coordinated build. The native suite measures the same input with both compilers and alternates which runs first. It checks the server-function manifest, hashed asset relationships, and rendered label. Building the Rust library and checking the rendered document fall outside the timing interval.

The [browser workload](../tests/performance/browser.ts) runs the HTML development host with Solid refresh. It checks the initial picker count, edits a single file, and verifies that the original input and its sibling signal survive. The `invalidated` count records picker loads that returned compiled contents. `compile` times the edited picker's loader, including source selection, reading, JSX compilation, and refresh. `writeToDOM` includes writing the file, watcher dispatch, compilation, delivery, DOM observation, and the driver round trip. It ends before any guarantee about paint.

## Read the browser timings

The browser navigates directly to `/seats`. The benchmark instruments a private copy of the example client and saves the server-rendered button before running the original hydration call. Each sample must keep that node, receive a trusted click, and display the expected inventory and submission count. The browser clock measures startup independently of browser process launch.

| Metric | Interval |
| --- | --- |
| `firstByte` and `load` | Navigation start to the browser's response start and load event end, respectively. |
| `hydration` | Immediately before the client entry runs its hydration call through Solid's `onHydrationEnd` callback. |
| `navigationToHydration` | Navigation start through that same callback, including loading the entry and dependencies. |
| `frame` | Navigation start through two animation frame callbacks after both hydration and load. This approximates an opportunity to paint. |
| `clickToUpdate` | The native click through a DOM observer seeing the live count and submitted form change. |

[Bun's WebKit backend](https://bun.com/docs/runtime/webview#backends) requires macOS. A missing backend fails the requested run. A combined browser report includes contention between the two engines, so compare it with another combined run. Use separate single-engine reports to isolate one engine.

## Interpret load and memory

The load tests use loopback and an in-memory application. The measurements include client work. They cannot predict capacity behind TLS, a remote database, or a network of slow clients.

- **Streaming.** The [client](../tests/performance/stream.ts) requests 1, 8, or 32 pages concurrently from a separate Bun process. Each page must deliver the correct header and loading shell. The client samples the server's resident memory while every render is waiting, holds for 30 ms, and releases the pages through HTTP. Completion includes the wait for the slowest shell and the release requests. A second batch verifies that each render is still active before aborting it. `abortToDispose` includes polling for Solid's cleanup over HTTP.
- **Mutations.** The [load generator](../tests/performance/live.ts) posts real forms to the compiled `book` reference at the same concurrency levels. It checks every returned count, including out-of-order responses. Throughput is the burst size divided by elapsed time to decode the complete burst. Client and server share a Bun process.
- **Live queries.** Each batch opens 1, 8, or 32 HTTP event streams and decodes the initial inventory. Each connection receives two successive updates. The next reservation waits for every reader to observe the current one. `propagation` measures individual delivery from the start of the booking request. `lastSubscriber` measures the slowest delivery for each booking. The workload aborts all subscriptions and checks for outstanding requests before proceeding.
- **Replacements.** The [revision workload](../tests/performance/revisions.ts) alternates two prebuilt applications with identical wire IDs and different inventory. It holds the outgoing page, installs the next graph, checks its read function, and requires the drain to remain pending. It then consumes the old page and awaits disposal. `install` and `drain` exclude the intervening registration check. There are ten warmups and 300 measured replacements by default. Use `--replacements 1000` for a longer run. The minimum is 200.

Inspect `revisions.heap.samples` and `revisions.rss.samples` in order. The first sample follows warmup. Subsequent samples follow every 25 replacements and the final replacement. The runner requests collection before reading the JavaScriptCore heap and process RSS. `closedHeap` and `closedRSS` follow host shutdown. Allocators can keep resident pages after the heap shrinks. Look for continuing growth over larger runs and compare the isolated revision suite separately from the core suite.

## Compare an upgrade

Use the same machine, command, suite, and counts on both sides. For the example above, change the dependency under evaluation, install the selected versions, and run the following.

```sh
bun run bench --suite build --baseline .cache/performance/build-before.json --output .cache/performance/build-after.json --tolerance 20
```

The [comparison](../tests/performance/measure.ts) checks the schema, workload, metric set, units, and sample counts. It recomputes medians and nearest-rank p95 values from the baseline's ordered samples. It accepts changed software versions. A damaged or incompatible baseline fails comparison. An existing output file is never overwritten.

The default tolerance is 20%. At that tolerance a median of 10 ms permits up to 12 ms, and a median throughput of 1,000 operations per second permits down to 800. The report includes each limit and the names of all regressions. A regression writes the comparison and exits with status 1. The [comparison tests](../tests/performance.test.ts) exercise both directions, the exact threshold, invalid samples, output preservation, and a failing command.

Review raw observations and p95 separately. The exit status uses medians. A p95 over seven observations is the maximum. Use more repetitions for tail behavior and keep the original baseline while investigating noise. Save a new baseline deliberately after deciding which trade-offs are acceptable.
