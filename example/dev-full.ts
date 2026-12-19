import { develop } from '@earthlings/solid-bun-plugin/development'

import { options } from './options'

await using host = await develop(options, Number(process.env['PORT'] ?? 3000))
console.log(host.url.href)
await new Promise<void>((resolve) => {
  process.once('SIGINT', resolve)
  process.once('SIGTERM', resolve)
})
