# Type checking and linting

[Overview](../README.md) · [Reference application](getting-started.md) · [Design decisions](design-decisions.md) · [Plugin tests](plugin-testing.md)

A Solid project has three different questions to answer. Does the editor understand the JSX? Does the code read reactive values in a place that tracks them? Can the selected build execute that code? Each question needs different evidence.

## Check the checkout

From the repository root, run `bun run format`, `bun run typecheck`, and `bun run lint`. Use a Bun build that provides `check`, `lint`, and `fmt`. [The reference version](upstream-testing.md#reference-versions) has all three. Formatting writes the source, tests, example, and package manifest, then runs Cargo's formatter for the optional bridge. Have Rust and `rustfmt` available for that step. Review the resulting changes.

| Project | Scope | Why it is separate |
| --- | --- | --- |
| [`tsconfig.json`](../tsconfig.json) | `src` and `tests` | Bun types, preserved modules, strict optional properties, and unchecked index access checks belong to the plugin and build tests. |
| [`example/tsconfig.json`](../example/tsconfig.json) | Build hosts and component sources | Extend the root settings with browser libraries, preserved JSX, and Solid 2's web types. |
| [`browser/tsconfig.json`](../browser/tsconfig.json) | Playwright and WebView tests and imported helpers | Callbacks run in a browser even though Bun launches the test. |
| [`native/tsconfig.json`](../native/tsconfig.json) | Native addon integration test and benchmark | Check the driver without requiring a compiled addon for ordinary builds. |

`bun run typecheck` checks all four scopes. A plain `bun check` at the root covers only the first. The Bake browser entry references the DOM library for the hydration root. [`bunfig.toml`](../bunfig.toml) enables type-aware linting, and the lint command accepts zero warnings. Run `cargo clippy --manifest-path native/Cargo.toml --locked --release --all-targets -- -D warnings` for the parser hook. Reactive correctness still needs the review and behavior checks below.

## Configure the editor

In the [example directory](getting-started.md#prepare-an-empty-example-directory), merge these fields into the TypeScript configuration. Keep existing settings needed by your project. Include the Bun types for `build.ts`. For an application with separate server and client configurations, restrict Bun globals to the build and server projects.

```json
{
  "compilerOptions": {
    "target": "ESNext",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "lib": ["ESNext", "DOM", "DOM.Iterable"],
    "types": ["bun"],
    "jsx": "preserve",
    "jsxImportSource": "@solidjs/web",
    "strict": true,
    "noEmit": true
  },
  "include": ["build.ts", "src"]
}
```

The [Solid 2 manual setup](https://docs.solidjs.com/getting-started/manual-setup/#configure-typescript) uses `@solidjs/web` for JSX types. Solid 1 examples often use `solid-js` as the import source and `solid-js/web` for the renderer. Mixing those conventions with the [Solid 2 exports](upstream-testing.md#reference-versions) can make an editor error look like a plugin failure.

With TypeScript and [Bun's type definitions](https://bun.com/docs/runtime/typescript) available in the application, check the example from its root. Add the development dependencies if the project does not already provide them.

```sh
bun add --dev typescript @types/bun
bun run tsc --noEmit
```

A successful type check says nothing about whether `onLoad` ran. Likewise, Bun can emit a bundle while a component's props fail type checking. Keep those results separate.

## Review the reactive boundary

A local variable that stores a snapshot is useful when the author actually wants an initial value. The same pattern in a live label stops updates.

```diff
-const label = remaining() + " left"
-return <span>{label}</span>
+const label = () => remaining() + " left"
+return <span>{label()}</span>
```

The accessor delays the read until the JSX binding runs. For a single use, `<span>{remaining()} left</span>` is simpler. Compare the [Solid 2 examples and common pitfalls](https://github.com/solidjs/solid/blob/c6b68980dfd19825eb7e5a072a4fd91ce436ace1/packages/solid/CHEATSHEET.md) before treating every snapshot as an error.

| Review question | Failure to catch | Useful control |
| --- | --- | --- |
| Where is a changing prop read? | Copying a changing value into an ordinary variable during component setup can freeze it. | A documented initial value that intentionally seeds local state can stay fixed. |
| When is a handler invoked? | `onClick={reserve()}` runs during setup if `reserve` performs the write directly. | `onClick={reserve}` passes the handler. A factory intentionally returning a handler is a different case. |
| Which import supplies the renderer? | A browser module imports a server entry or an old renderer subpath. | Browser and server can share the public `@solidjs/web` specifier with different export conditions. |
| What crosses into the client? | A component imports the compiler, a native binding, or a Bun-only build helper. | A type-only import disappears from the executing module. |
| What does the markup promise? | A button that looks disabled still accepts interaction. | Assert the native `disabled` property in the browser as well as the label. |

## Keep the build tool out of the application

```text
Build host              Application sources                Generated modules
──────────              ───────────────────                ─────────────────
Bun plugin              SeatPicker.tsx                     browser or server
    │                         │                               │
    ▼                         ▼                               ▼
@solidjs/compiler       solid-js and ./seats               @solidjs/web
```

A build configuration may import the plugin. Application components should have no path to its native compiler. When checking an emitted browser graph, inspect transitive inputs as well as direct imports. A shared utility can accidentally pull the build layer into the browser even when `SeatPicker.tsx` looks clean.

## Assign checks to the right tool

| Evidence | Appropriate owner | Limit |
| --- | --- | --- |
| Unknown prop, invalid event type, or absent module declarations | TypeScript using the project's configuration | Correct types cannot establish reactive tracking. |
| Import boundaries, accidental snapshots, or JSX conventions | Source review and compatible lint rules | Verify a rule against Solid 2 and a legitimate counterexample before enabling it. |
| Unsupported syntax or invalid native compiler options | Compiler diagnostics through the actual loader | A standalone compiler call bypasses file selection. |
| Wrong runtime, stale label, or broken navigation | [Integration and browser tests](plugin-testing.md) | Check the final artifacts with the same conditions used by the consumer. |

The build tests write intentionally invalid JSX into isolated projects and assert the resulting diagnostics. They remove those projects on teardown. Keep generated bundles and upstream snapshots outside autofix so the comparison still uses the intended bytes. A failing example in the guide is a reason to inspect the example and the underlying contract before changing the rule.
