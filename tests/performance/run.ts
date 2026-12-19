/** Each run produces one JSON document. Send all progress and failures to stderr. */
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { parseArgs } from 'node:util'

import { builds, production } from './build'
import { compare, Measurements } from './measure'

const help = `bun run bench [--suite core|build|native|stream|live|revisions|browser|chromium|webview]
  --runs N             Measured repetitions after one warmup (default 7)
  --replacements N     Drained graphs after ten warmups (default 300, minimum 200)
  --output FILE        Write a new report instead of printing JSON
  --baseline FILE      Compare to a previous run of the same workload
  --tolerance PERCENT  Allowed median regression with --baseline (default 20)`

function count(input: string, name: string, minimum: number) {
  const n = Number(input)
  if (!Number.isSafeInteger(n) || n < minimum)
    throw new RangeError(`${name} must be an integer of at least ${minimum}.`)
  return n
}

async function run(suite: string, metrics: Measurements) {
  switch (suite) {
    case 'core':
    case 'build':
      await production(metrics)
      await builds(metrics)
      if (suite === 'core') {
        await run('stream', metrics)
        await run('live', metrics)
        await run('revisions', metrics)
      }
      return
    case 'native':
      return builds(metrics, true)
    case 'stream':
      return (await import('./stream')).streaming(metrics)
    case 'live':
      return (await import('./live')).live(metrics)
    case 'revisions':
      return (await import('./revisions')).revisions(metrics)
    case 'browser':
    case 'chromium':
    case 'webview': {
      const { browser } = await import('./browser')
      const engines = suite === 'browser' ? (['chromium', 'webview'] as const) : ([suite] as const)
      const results = await Promise.allSettled(engines.map((engine) => browser(metrics, engine)))
      const errors = results
        .filter((result) => result.status === 'rejected')
        .map((result): unknown => result.reason)
      if (errors.length) throw new AggregateError(errors, 'A requested browser benchmark failed.')
      return
    }
    default:
      throw new TypeError('Unknown benchmark suite ' + suite)
  }
}

async function main() {
  const { values } = parseArgs({
    args: Bun.argv.slice(2),
    strict: true,
    allowPositionals: false,
    options: {
      help: { type: 'boolean' },
      suite: { type: 'string', default: 'core' },
      runs: { type: 'string', default: '7' },
      replacements: { type: 'string', default: '300' },
      baseline: { type: 'string' },
      output: { type: 'string' },
      tolerance: { type: 'string' },
    },
  })
  if (values.help) {
    console.log(help)
    return
  }
  const { suite, baseline, output } = values
  const tolerance = Number(values.tolerance ?? 20)
  if (
    values.tolerance !== undefined &&
    (!baseline || !values.tolerance.trim() || !(tolerance >= 0 && tolerance < 100))
  )
    throw new TypeError('Use --tolerance with a baseline and a percentage from 0 to less than 100.')
  if (output === '' || baseline === '') throw new TypeError('Expected a report path.')
  const metrics = new Measurements(
    count(values.runs, 'runs', 1),
    count(values.replacements, 'replacements', 200),
  )
  if (output && (await Bun.file(output).exists()))
    throw new Error('Choose a new output file. The existing report was left intact.')
  const prior: unknown = baseline ? await Bun.file(baseline).json() : undefined
  await run(suite, metrics)
  const report = metrics.report(suite)
  const comparison = baseline ? compare(report, prior, tolerance) : undefined
  const payload = JSON.stringify({ ...report, comparison }, null, 2) + '\n'
  if (output) {
    await mkdir(dirname(output), { recursive: true })
    await writeFile(output, payload, { flag: 'wx' })
  } else await Bun.write(Bun.stdout, payload)
  metrics.progress(
    `Recorded ${Object.keys(report.metrics).length} measurements for ${suite}${output ? ' in the requested file' : ' on stdout'}`,
  )
  if (comparison?.regressions.length) {
    console.error('Median regressions above the selected tolerance', comparison.regressions.join(', '))
    process.exitCode = 1
  } else if (comparison) metrics.progress('All measured medians meet the selected tolerance')
}
await main()
