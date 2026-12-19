import { expect, test } from 'bun:test'
import { basename } from 'node:path'
import { brotliDecompressSync } from 'node:zlib'

import { buildApplication, buildRevision, loadApplication } from '@earthlings/solid-bun-plugin/application'
import { ApplicationHost } from '@earthlings/solid-bun-plugin/revisions'
import { serveApplication } from '@earthlings/solid-bun-plugin/server'

import { office, project, required } from './project'

function request(url: string | URL, encoding: string, method = 'GET', validator?: string) {
  return new Request(url, {
    method,
    headers: { 'Accept-Encoding': encoding, ...(validator && { 'If-None-Match': validator }) },
  })
}

test('the production build minifies scripts and styles and embeds the smaller encodings of each', async () => {
  await using app = await project()
  await app.copyExample()
  const css = Array.from({ length: 80 }, (_, i) => '.section-' + String(i) + ' { padding: 0px 0px 0px 0px; }')
  await app.write('src/shell.css', css.join('\n'))
  const options = office(app)
  const build = await buildApplication(options)
  const plain = await buildApplication({ ...options, minify: false, precompress: false })
  const dev = await buildRevision(options, 'local')
  const host = await loadApplication(build)
  for (const ext of ['.js', '.css']) {
    const largest = (pair: typeof build) =>
      required(
        pair.client.outputs.filter((file) => file.path.endsWith(ext)).sort((a, b) => b.size - a.size)[0],
        'asset',
      )
    const file = largest(build)
    expect(file.size).toBeLessThan(largest(plain).size)
    const url = 'http://localhost/assets/' + basename(file.path)
    for (const coding of ['br', 'gzip']) {
      const response = await host.fetch(request(url, coding))
      expect(response.headers.get('content-encoding')).toBe(coding)
      const compressed = await response.bytes()
      expect(compressed.length).toBeLessThan(file.size)
      const bytes = coding === 'br' ? brotliDecompressSync(compressed) : Bun.gunzipSync(compressed)
      expect(Buffer.compare(bytes, new Uint8Array(await file.arrayBuffer()))).toBe(0)
    }
  }
  expect(build.entry.size).toBeLessThan(plain.entry.size)
  for (const result of [plain, dev]) {
    await using revisions = new ApplicationHost()
    await revisions.replace(result)
    const path = new URL(required(result.assets.scripts[0], 'entry'), 'http://localhost/')
    const response = await revisions.fetch(request(path, 'br,gzip'))
    expect(response.headers.has('content-encoding')).toBe(false)
    expect((await response.text()).length).toBeGreaterThan(0)
    expect((await revisions.fetch(request(path, 'identity;q=0'))).status).toBe(406)
  }
})

test('direct routes and revision requests select the same bytes and validate each representation separately', async () => {
  await using app = await project()
  await app.copyExample()
  const build = await buildApplication(office(app))
  await using host = new ApplicationHost()
  await host.replace(build)
  using server = serveApplication(await loadApplication(build), { port: 0 })
  const url = new URL(required(build.assets.scripts[0], 'app script'), server.url)
  const get = (encoding: string, method?: string, tag?: string) =>
    fetch(request(url, encoding, method, tag), { decompress: false })
  const identity = await get('identity')
  const original = await identity.bytes()
  const tags = new Map<string, string>()
  for (const [header, expected] of [
    ['gzip, br', 'br'],
    ['BR;q=0.3, gzip;q=0.7', 'gzip'],
    ['gzip;q=0, *;q=1', 'br'],
    ['br;q=0, gzip;q=0', 'identity'],
    ['gzip;q=0.4, identity;q=1', 'identity'],
    ['identity;q=0, br;q=0.2', 'br'],
    ['*;q=0, identity;q=1', 'identity'],
    ['deflate', 'identity'],
    ['br;q=bad, gzip', 'gzip'],
    ['', 'identity'],
  ] as const) {
    const response = await get(header)
    const other = await host.fetch(request(url, header))
    expect(response.status).toBe(200)
    expect(response.headers.get('vary')).toBe('Accept-Encoding')
    expect(response.headers.get('cache-control')).toContain('immutable')
    expect(response.headers.get('content-type')).toContain('javascript')
    expect(response.headers.get('content-encoding') ?? 'identity').toBe(expected)
    const bytes = await response.bytes()
    expect(Buffer.compare(bytes, await other.bytes())).toBe(0)
    const tag = required(response.headers.get('etag'), 'validator')
    tags.set(expected, tag)
    const head = await get(header, 'HEAD')
    expect(head.headers.get('etag')).toBe(tag)
    expect(head.headers.get('content-length')).toBe(String(bytes.length))
    expect((await head.bytes()).length).toBe(0)
    const cached = await get(header, 'GET', '"older", W/' + tag)
    expect(cached.status).toBe(304)
    expect(cached.headers.get('vary')).toBe('Accept-Encoding')
    expect(cached.body).toBeNull()
    if (expected === 'identity') expect(Buffer.compare(original, bytes)).toBe(0)
  }
  expect(new Set(tags.values()).size).toBe(3)
  const different = await get('gzip', 'GET', tags.get('br'))
  expect(different.status).toBe(200)
  expect(Buffer.compare(Bun.gunzipSync(await different.bytes()), original)).toBe(0)
  expect((await get('br', 'HEAD', '*')).status).toBe(304)
  expect((await get('identity;q=0,br;q=0,gzip;q=0')).status).toBe(406)
  expect((await get('*;q=0')).status).toBe(406)
  expect((await get('gzip', 'POST')).status).toBe(405)
  expect((await fetch(url.href + '.br')).status).toBe(404)
  expect((await fetch(url.href + '.gz')).status).toBe(404)
})
