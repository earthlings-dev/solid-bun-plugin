# Deploy a Solid application as one executable

[Overview](../README.md) · [Application builds](application.md) · [Testing](plugin-testing.md)

Build from the checkout and run the resulting executable directly. Each command below uses a separate process with a fresh two-seat inventory. Stop the server with `Ctrl+C` before running the other variant.

```sh
bun run example:compile
./example/dist/office
```

```sh
bun run example:compile --aot
./example/dist/office-aot
```

Visit `/seats`, reserve once, and check `/api/count` for `1`. Return to `/seats` in a fresh tab. The server response should already contain the new count. The default address is `127.0.0.1:3000`. The executable accepts `HOST` and `PORT` from the process environment. Keep this public-admission example on loopback.

## Package the result of compilation

```ts
import { buildApplication } from "@earthlings/solid-bun-plugin/application"
import { compileApplication } from "@earthlings/solid-bun-plugin/executable"
import { options } from "./options"

const build = await buildApplication(options)
await compileApplication(build, { outfile: "./dist/office", aot: false })
```

The [packager](../src/executable.ts) gives Bun two in-memory modules. The first statically imports the completed private entry and starts the HTTP server. The second already contains the renderer, function registrations, and browser assets. Running an application build during executable startup would require the compiler, source tree, and writable build directory on the deployment machine.

```text
Build machine                                  Deployment machine
─────────────                                  ──────────────────
TSX + compiler ──▶ client browser files ─┐
                                         ├─▶ executable ──▶ Bun HTTP server
server and registrations ────────────────┘                       │
                                                      ┌──────────┴──────────┐
                                                      ▼                     ▼
                                               public browser files    private execution
```

Distribute the executable to the server operator. Treat it like any other private server application. The executable contains server code and is unsuitable for public download. The included application needs no separate Bun installation or runtime compiler. Files opened independently by your own code, such as a database or configuration file, still need a deployment policy. The packager disables automatic `.env` and `bunfig.toml` loading. Supply environment settings deliberately.

## Choose an execution mode

| Decision | Default executable | Experimental AOT |
| --- | --- | --- |
| `compileApplication` | `aot: false` | `aot: true` |
| Runtime code | Bundled JavaScript and Bun's JIT | Compiled machine code |
| Build host | Build and test the intended deployment target | Compile on the intended platform using a compatible Bun release |
| Diagnosis | Compare behavior with the ordinary server | Check read-only built-ins, dynamic loads, and AOT diagnostics |
| Cost to compare | File size, startup, and sustained service | The same workload plus the extra build cost |

See [Bun's compiler overview](https://bun.com/docs/compiler) and [compatibility guidance](https://bun.com/docs/compiler/compatibility). The executable build itself does not follow [input source maps](https://bun.com/docs/bundler#inputsourcemaps). Keep ordinary server maps privately for diagnosing the matching bundle. A successful AOT build alone cannot establish the original TSX coordinates of a runtime exception.

## Measure the application you ship

Run `bun run test:chromium --test-name-pattern "executable serves"`. The [shared browser workload](../browser/behavior.ts) builds each mode, copies only the executable into a fresh directory, and starts it with an empty `PATH`. It records build duration, bytes, startup through the first printed address, and elapsed time to read twenty sequential SSR pages. It then exercises navigation, both browser sessions, styles, submissions, streamed inventory, and a fresh SSR request.

Treat the printed numbers as local observations. They include process and loopback overhead. Compare several runs on the same host before choosing a mode. For long-running services also measure concurrent latency, memory, and throughput under production traffic. A smaller executable or a faster cold start can matter more for a frequently started program than for a server that runs for weeks.
