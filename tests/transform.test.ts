import { expect, test } from 'bun:test'

import { load } from '../src/compile'
import { configure } from '../src/options'
import { project } from './project'

test('JSX and TSX return Bun loaders for the language left after Solid compilation', async () => {
  await using app = await project()
  const settings = configure({ generate: 'dom', sourceRoots: [app.dir] })
  for (const [name, body, loader] of [
    ['Typed.tsx', 'export const Panel = (props: {count:number}) => <span>{props.count}</span>', 'ts'],
    ['Plain.jsx', 'export const Title = () => <h1>Seats</h1>', 'js'],
    ['Empty.tsx', '', 'ts'],
  ] as const) {
    await app.write(name, body)
    const output = await load({ namespace: 'file', path: app.path(name) }, settings)
    if (!output || !('loader' in output)) throw new Error('Expected a compiled source module.')
    expect(output.loader).toBe(loader)
    expect(() => new Bun.Transpiler({ loader: output.loader }).transformSync(output.contents)).not.toThrow()
  }
})

test('only development emits a portable component location', async () => {
  const request = { namespace: 'file', path: Bun.resolveSync('../example/src/client.tsx', import.meta.dir) }
  for (const dev of [true, false]) {
    const output = await load(request, configure({ generate: 'dom', dev, sourceRoots: ['example/src'] }))
    if (!output || !('contents' in output)) throw new Error('Expected a compiled client entry.')
    expect(output.contents).not.toContain(process.cwd())
    expect(output.contents.includes('example/src/client.tsx:')).toBe(dev)
  }
})

test('an accepted file that disappears reports a read failure', async () => {
  const settings = configure({ generate: 'dom' })
  const output = await load({ namespace: 'file', path: settings.cwd + '/src/gone.tsx' }, settings)
  if (!output || !('errors' in output)) throw new Error('Expected a read failure.')
  const error = output.errors?.[0]
  expect(error?.location?.file).toBe('src/gone.tsx')
  expect(error?.text).toContain('[solid:read]')
  expect(error?.text).not.toContain(settings.cwd)
})
