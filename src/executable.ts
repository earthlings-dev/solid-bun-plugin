/** Package a completed server graph. The deployed executable never invokes the Solid compiler. */
import { resolve } from 'node:path'

import type { ApplicationBuild } from './application'

/** Write a Bun executable at outfile. AOT builds require the running platform and Bun revision. */
export async function compileApplication(
  build: ApplicationBuild,
  options: { outfile: string; aot?: boolean },
) {
  const outfile = resolve(options.outfile)
  const main = './solid-host.mjs'
  const bundle = './solid-private.mjs'
  const result = await Bun.build({
    entrypoints: [main],
    target: 'bun',
    files: {
      [bundle]: await build.entry.text(),
      [main]: `import app,{serveApplication} from './solid-private.mjs'
        const server=serveApplication(app,{hostname:process.env.HOST||'127.0.0.1',port:Number(process.env.PORT??3000)})
        console.log(server.url.href)`,
    },
    compile: { outfile, aot: options.aot ?? false, autoloadDotenv: false, autoloadBunfig: false },
    throw: false,
  })
  if (!result.success) throw new AggregateError(result.logs, result.logs.map((log) => log.message).join('\n'))
  return outfile
}
