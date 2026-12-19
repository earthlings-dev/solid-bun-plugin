import { expect, test } from 'bun:test'
import { join } from 'node:path'

import { compare, Measurements, summarize } from './performance/measure'
import { project, required } from './project'

test('summary statistics retain the ordered samples and reject incomplete timing series', () => {
  const samples = [9, 3, 2, 6]
  expect(summarize('ms', samples)).toEqual({ unit: 'ms', samples: [9, 3, 2, 6], median: 4.5, p95: 9 })
  expect(
    summarize(
      'ms',
      Array.from({ length: 20 }, (_, i) => 20 - i),
    ).p95,
  ).toBe(19)
  for (const invalid of [[], [NaN], [Infinity], [-1]])
    expect(() => summarize('ms', invalid)).toThrow('finite')
})

function report(latency: number, throughput: number) {
  const series = new Measurements(3, 300)
  series.record('response', 'ms', latency, latency + 5, latency)
  series.record('throughput', 'ops/s', throughput, throughput - 5, throughput)
  return series.report('live')
}

test('comparison permits upgrades and treats falling throughput and rising latency as regressions', () => {
  const baseline = report(10, 100)
  baseline.versions.bun = 'older'
  expect(compare(report(12, 80), baseline, 20).regressions).toEqual([])
  expect(compare(report(12.01, 79), baseline, 20).regressions).toEqual(['response', 'throughput'])
  expect(compare(report(8, 140), baseline, 0).regressions).toEqual([])
  expect(() => compare(report(10, 100), baseline, NaN)).toThrow('Tolerance')
})

test('a changed workload or damaged series cannot silently pass a performance comparison', () => {
  const current = report(10, 100)
  const base = report(10, 100)
  expect(() => compare(current, { ...base, workload: { ...base.workload, arch: 'other' } }, 20)).toThrow(
    'differ',
  )
  expect(() => compare(current, { ...base, metrics: {} }, 20)).toThrow('differ')
  const metric = required(base.metrics['response'], 'response latency')
  metric.median += 1
  expect(() => compare(current, base, 20)).toThrow('summary')
  metric.samples.pop()
  expect(() => compare(current, base, 20)).toThrow('Incompatible')
})

async function run(...args: string[]) {
  const child = Bun.spawn([process.execPath, join(import.meta.dir, 'performance/run.ts'), ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 12000,
  })
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    Bun.readableStreamToText(child.stdout),
    Bun.readableStreamToText(child.stderr),
  ])
  return { code, stdout, stderr }
}

test('the performance runner emits JSON on stdout and keeps the original baseline after a regression', async () => {
  await using app = await project()
  const args = ['--suite', 'live', '--runs', '2']
  const first = await run(...args)
  expect(first.code).toBe(0)
  expect(first.stderr).toContain('32 live clients')
  const result: unknown = JSON.parse(first.stdout)
  if (
    !result ||
    typeof result !== 'object' ||
    !('metrics' in result) ||
    !result.metrics ||
    typeof result.metrics !== 'object'
  )
    throw new TypeError('Expected a complete benchmark report.')
  expect(result.metrics).toMatchObject({
    'live.32.lastSubscriber': { unit: 'ms' },
    'mutation.32.throughput': { unit: 'ops/s' },
  })
  const key = 'mutation.32.throughput'
  const baseline = JSON.stringify({
    ...result,
    metrics: { ...result.metrics, [key]: summarize('ops/s', [1e12, 1e12]) },
  })
  const file = app.path('baseline.json')
  await app.write('baseline.json', baseline)
  const guarded = await run(...args, '--baseline', file, '--output', file)
  expect(guarded.code).not.toBe(0)
  expect(guarded.stderr).toContain('existing report')
  expect(guarded.stdout).toBe('')
  const failed = await run(...args, '--baseline', file, '--output', app.path('result.json'))
  expect(failed.code).toBe(1)
  expect(failed.stderr).toContain(key)
  expect(failed.stdout).toBe('')
  expect(await Bun.file(file).text()).toBe(baseline)
  const saved: unknown = await Bun.file(app.path('result.json')).json()
  if (
    !saved ||
    typeof saved !== 'object' ||
    !('comparison' in saved) ||
    !saved.comparison ||
    typeof saved.comparison !== 'object' ||
    !('regressions' in saved.comparison)
  )
    throw new TypeError('Missing regression comparison.')
  expect(saved.comparison.regressions).toContain(key)
}, 15000)
