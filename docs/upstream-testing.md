# Upstream testing and version changes

[Overview](../README.md) · [Plugin tests](plugin-testing.md) · [Source formats](source-formats.md) · [Linting](linting.md)

A compiler fixture can establish how Solid lowers a particular expression. A Bun integration test establishes whether those operations reach the correct runtime. Use both observations when deciding whether an upgrade preserves behavior.

## Reference versions

Use `bun install --frozen-lockfile` with the [lockfile](../bun.lock) and run the [plugin and Chromium suites](plugin-testing.md). The initial verification used Linux x64, Bun `1.5.0-canary.1+a04efd85d`, and Playwright `1.66.1`. A dependency's platform list alone does not establish compatibility on each host.

| Surface | Reference | What to compare |
| --- | --- | --- |
| Bun | [`bun-types@1.5.0`](https://www.npmjs.com/package/bun-types/v/1.5.0) and [plugin API](https://bun.com/docs/bundler/plugins) | Installed Bun version, loader result, failure reporting, build target, and graph resolution |
| Runtime reload | [Bun URL and file watchers](https://github.com/oven-sh/bun/blob/a04efd85d90501b674357b8fa00df0e345e52187/src/runtime/jsc_hooks.rs#L2774-L2821) | Edit an imported component twice under both flags, leaving its entry and TypeScript dependency untouched. |
| Bake and replacement | [Bake framework](https://github.com/oven-sh/bun/blob/a04efd85d90501b674357b8fa00df0e345e52187/src/runtime/bake/config/framework.rs) and [ModuleGraph](https://bun.com/docs/runtime/module-graph) | Check per-module side, client routes, symbol isolation, cancellation, and resource shutdown. |
| DOM and browsers | `happy-dom@21.0.4`, Playwright Chromium, and [Bun WebView](https://bun.com/docs/runtime/webview) | Exercise the runtime preload separately from the [real browser pair](plugin-testing.md#run-both-browser-engines). |
| Rust bridge | [Cargo lockfile](../native/Cargo.lock) and [compiler API](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/compiler/src/lib.rs) | Check the Node-API external, loader kinds, emitted bytes, and build timings. |
| Core and renderer | [`solid-js@2.0.5`](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/solid/package.json) and [`@solidjs/web@2.0.5`](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/web/package.json) | Matching runtime families and browser/server exports |
| Native compiler | [`@solidjs/compiler@2.0.4`](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/compiler/package.json) | Binding availability, transformation options, helper imports, and retained types |
| Router fixture | [`@solidjs/router@2.0.1`](https://github.com/solidjs/solid-router/blob/7347290a64408d8abe1c4c12d35c74ce0625dd7a/package.json) | Source export, nested JSX, link claims, and route selection |
| Optional language fixture | [`@reactivescript/compiler@0.3.1`](https://github.com/solidjs/reactivescript/blob/eb31e297a9047b6f3a251814348b392f413ce1e9/compiler/package.json), [`@reactivescript/runtime@0.3.1`](https://github.com/solidjs/reactivescript/blob/eb31e297a9047b6f3a251814348b392f413ce1e9/runtime/README.md), and `@solidjs/signals@2.0.5` | Entry-level checking, module ownership, diagnostics, CSS shape, and mounting |

The Solid runtime packages and compiler have different release schedules. In this example, matching the compiler's version number to the runtime's would change the requested tool. Pin each published package independently, then check its peer requirements and actual exports. A newer source revision can still have the same manifest version.

## Read one compiler fixture three ways

The Solid repository contains [input programs](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/babel-plugin/test/__dom_hydratable_fixtures__/textInterpolation/code.js) and native compiler outputs. Follow the `trailingExpr` case, a span with a static greeting followed by a dynamic name. This is the same boundary the seat picker exercises with its changing number.

Here is the distinguishing part of each checked-in output for the source expression `<span>Hello {name}</span>`. The excerpts show individual calls in evaluation order, omitting declarations and intermediate statements. The helper names are local to these fixtures.

```text
Mount       _tmpl$()                        → _$insert(_el$4, name, null)
Hydrate     _$getNextElement(_tmpl$4)       → _$getNextMarker(_el$6.nextSibling)
                                            → _$insert(_el$4, name, _el$7, _el$8)
Server      _$ssrHydrationKey()             → _$escape(name)
                                            → _$ssr(_tmpl$4, _v$4, _v$5)
```

Compare the last two arguments to `_$insert`. The hydrating client has to find the boundaries of text already in the page. The server supplies the structure for that search. The local Chromium test exercises this distinction using the seat count. The upstream suites remain separate from the local commands.

| Fixture | Essential operations in order | Distinguishing observation |
| --- | --- | --- |
| [Browser DOM](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/compiler/__tests__/fixtures/dom/textInterpolation/output.js#L27-L35) | Instantiate the span template, then insert the value. | A new node can be created without existing markup. |
| [Hydrating DOM](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/compiler/__tests__/fixtures/dom-hydratable/textInterpolation/output.js#L33-L42) | Obtain the next element, locate marker boundaries, then insert at that position. | The generated code knows how to locate an existing region. |
| [Hydratable SSR](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/compiler/__tests__/fixtures/ssr-hydratable/textInterpolation/output.js#L80-L89) | Generate the hydration key, escape the value, then combine it with markup. | The server provides the structure the client must find. |

Upstream [DOM](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/compiler/__tests__/dom-hydratable-fixtures.test.js) and [SSR](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/compiler/__tests__/ssr-hydratable-fixtures.test.js) suites set test-specific renderer names such as `r-dom` and `r-server`. Those names are fixture inputs. A real application should reach `@solidjs/web`. Compare an upstream snapshot with its own options before comparing a plugin build with the actual application options.

A changed helper name might preserve all behavior. Conversely, a helper name surviving minification says little about runtime invocation. Run the browser checks with a value containing `<` and `&`. Inspect both serialized markup and the final text node to distinguish correct escaping, raw HTML injection, and double escaping.

## Select fixtures by the failure they distinguish

| Concern | Evidence in the upstream source | Additional observation for the Bun adapter |
| --- | --- | --- |
| Event handling | [Delegated event output](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/compiler/__tests__/fixtures/dom-hydratable/eventExpressions/output.js) | A click on a hydrated button updates the same element once. |
| Type-only bindings | [SSR props tests](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/compiler/__tests__/ssr-props-types.test.js) | Bun can finish the type pass without resolving an erased name as a runtime value. |
| Compiler diagnostics | [Transform tests](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/compiler/__tests__/transform.test.js) | A rejected attribute reaches the caller with the original file and useful guidance. |
| Routing | [Client claims](https://github.com/solidjs/solid-router/blob/7347290a64408d8abe1c4c12d35c74ce0625dd7a/test/claims.spec.tsx) and [server anchor tests](https://github.com/solidjs/solid-router/blob/7347290a64408d8abe1c4c12d35c74ce0625dd7a/test/server/ssr-anchors.spec.tsx) | Resolve the published source package through its `.js` intermediary and test `/seats` before and after navigation. |
| Scoped styles | [TSRX style parity](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/compiler/__tests__/tsrx-style-parity.test.js) | The CSS reaches the page, affects only the intended node, and changes after a style-only edit. |

## ReactiveScript

Use [the Node binding cases](https://github.com/solidjs/reactivescript/blob/eb31e297a9047b6f3a251814348b392f413ce1e9/compiler/test/node.mjs) to identify program-level inputs. A successful compile of one component cannot establish that a child imported by several modules is instantiated or styled correctly.

For the shop case, compare the returned entry and module keys against `main.rx`, `catalog.rx`, `cart.rx`, and `ui.rx`. Exercise a missing entry, a failed checker rule, and a repaired child module. Verify the [stylesheet ownership](source-formats.md#check-which-result-owns-the-css) of the exact archive being tested. Keep the extension's results separate from the JSX matrix.

## Check a version change

Save [comparable performance reports](performance.md#compare-an-upgrade) before and after upgrading. Keep the input sizes, browser selection, repetitions, and machine fixed. Rebuild the native addon before comparing coordinated compiler paths.

1. Capture the current lockfile identity, application revision, `bun --version`, platform, exact package versions, selected conditions, and renderer. Record whether an upstream comparison used an archive or a particular source revision.
2. Establish a baseline with the [seat picker](getting-started.md), [paired hydration](ssr.md), and each extension in the claimed support range. Record missing environments as untested.
3. Change one compatible group at a time. When peers force a coordinated update, record the group. Inspect actual resolved packages before attributing a change to one member.
4. Compare the same input at the direct compiler boundary, Bun loader, final bundle, and runtime. Preserve diagnostics from the first differing stage. Recheck a neighboring case that should remain unchanged.
5. Explain every changed expectation. If the direct compiler agrees but the Bun result differs, inspect selection, loader choice, and runtime resolution. If both transforms change, inspect the upstream options and release before accepting new snapshots.
6. Publish a support claim only for the combinations exercised. Distinguish passed checks, failures, skipped cases, and checks that never ran. Check [composed positions](source-maps.md), [direct execution](runtime.md), [refresh and fallback](hmr.md), and [paired function dispatch](server-functions.md) independently. A change in a runtime condition can leave successful builds with inert behavior.

A useful result names the input and tells the next maintainer where to reproduce the difference. A count of matching upstream fixtures cannot replace the application behavior the fixtures were chosen to protect.
