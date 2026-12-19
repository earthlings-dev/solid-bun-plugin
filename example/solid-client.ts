import { solid } from '@earthlings/solid-bun-plugin'

export default solid({ generate: 'dom', dev: true, refresh: process.argv.includes('--refresh') })
