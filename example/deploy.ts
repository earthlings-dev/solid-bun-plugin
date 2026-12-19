/** Compile the application once before packaging either executable. */
import { buildApplication } from '@earthlings/solid-bun-plugin/application'
import { compileApplication } from '@earthlings/solid-bun-plugin/executable'

import { options } from './options'

const aot = Bun.argv.includes('--aot')
const outfile = aot ? './dist/office-aot' : './dist/office'
const start = performance.now()
console.error('Building the browser and server graphs.')
const build = await buildApplication(options)
console.error('Packaging', outfile, aot ? 'with AOT' : 'with the JIT')
await compileApplication(build, { outfile, aot })
console.log({ outfile, bytes: Bun.file(outfile).size, ms: Math.round(performance.now() - start) })
