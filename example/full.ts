import { buildApplication, loadApplication } from '@earthlings/solid-bun-plugin/application'
import { serveApplication } from '@earthlings/solid-bun-plugin/server'

import { options } from './options'

const build = await buildApplication(options)
const application = await loadApplication(build)
const server = serveApplication(application, { port: Number(process.env['PORT'] ?? 3000) })
console.log(server.url.href)
