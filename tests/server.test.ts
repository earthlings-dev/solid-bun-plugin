import { expect, test } from 'bun:test'

import { project, serve } from './project'

test('a missing native binding fails the first owned load before the server starts', async () => {
  await using app = await project()
  await app.copyExample()
  const child = Bun.spawn([process.execPath, 'build.ts'], {
    cwd: app.dir,
    env: { ...process.env, PORT: '0', SOLID_COMPILER_NATIVE: './missing-binding.node' },
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 3000,
  })
  const [exit, stdout, stderr] = await Promise.all([
    child.exited,
    Bun.readableStreamToText(child.stdout),
    Bun.readableStreamToText(child.stderr),
  ])
  expect(exit).toBe(1)
  expect(stdout).not.toContain('http://')
  expect(stderr).toContain('[solid:binding]')
  expect(stderr).toContain(`${process.platform}-${process.arch}`)
  expect(stderr).toContain('missing-binding.node')
})

test('a clean Bun process serves a fresh picker and a matching JavaScript asset', async () => {
  await using app = await project()
  await app.copyExample()
  await using server = await serve(app.dir, 'ssr.ts')
  const [first, second, asset, missing] = await Promise.all(
    ['', '', 'hydrate.js', 'missing.js'].map((path) => fetch(server.url + path)),
  )
  for (const page of [first, second]) {
    if (!page) throw new Error('Missing HTML response.')
    expect(page.status).toBe(200)
    const body = await page.text()
    expect(body.indexOf('<script>')).toBeGreaterThan(0)
    expect(body.indexOf('<button')).toBeGreaterThan(body.indexOf('<script>'))
    expect(body.indexOf('/hydrate.js')).toBeGreaterThan(body.indexOf('</button>'))
  }
  expect(asset?.headers.get('content-type')).toContain('javascript')
  expect(missing?.status).toBe(404)
})
