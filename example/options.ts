import type { ApplicationOptions } from '@earthlings/solid-bun-plugin/application'

export const options: ApplicationOptions = {
  client: './src/full-client.tsx',
  server: './src/full-server.tsx',
  pages: './src/pages',
  packages: ['@solidjs/router'],
  conditions: ['solid'],
}
