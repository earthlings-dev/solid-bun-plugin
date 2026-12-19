/** Store raw samples in observation order. Sorting a copy preserves memory trends across replacements. */
import { cpus } from 'node:os'

import { dependencies, devDependencies, version } from '../../package.json'
import { required } from '../project'

type Unit = 'ms' | 'bytes' | 'ops/s' | 'modules' | 'ratio'

export interface Metric {
  unit: Unit
  samples: number[]
  median: number
  p95: number
}

export function summarize(unit: Unit, samples: number[]): Metric {
  if (!samples.length || samples.some((sample) => !Number.isFinite(sample) || sample < 0))
    throw new RangeError('Expected a nonempty series of finite, nonnegative measurements.')
  const sorted = samples.toSorted((a, b) => a - b)
  const at = (i: number) => required(sorted[i], 'observation')
  const half = (sorted.length - 1) / 2
  return {
    unit,
    samples,
    median: (at(Math.floor(half)) + at(Math.ceil(half))) / 2,
    p95: at(Math.ceil(sorted.length * 0.95) - 1),
  }
}

export function now() {
  return Bun.nanoseconds() / 1e6
}

/** Keep the first pass for warmup. Every pass must validate its results. */
export async function repeat(runs: number, work: (index: number) => Promise<void>) {
  for (let i = 0; i <= runs; i++) await work(i)
}

export class Measurements {
  private readonly series = new Map<string, { unit: Unit; samples: number[] }>()
  private readonly start = now()
  readonly browsers: Record<string, string> = {}
  readonly tools: Record<string, string> = {}
  readonly fixtures: Record<string, string> = {}
  readonly evidence: Record<string, unknown> = {}
  private readonly pairs = new Map<string, { subject: string; reference: string }>()

  constructor(
    readonly runs: number,
    readonly replacements: number,
  ) {}

  progress(message: string) {
    console.error('[' + ((now() - this.start) / 1000).toFixed(2) + 's] ' + message)
  }

  record(name: string, unit: Unit, ...samples: number[]) {
    const series = this.series.get(name) ?? { unit, samples: [] }
    if (series.unit !== unit) throw new TypeError('Inconsistent units for ' + name)
    series.samples.push(...samples)
    this.series.set(name, series)
  }

  /** Keep absolute costs as well as the paired cost of each subject relative to its control. */
  pair(subject: string, reference: string) {
    const name = subject + '.relativeTo.' + reference
    if (this.pairs.has(name)) throw new Error('Duplicate comparison for ' + name)
    this.pairs.set(name, { subject, reference })
  }

  report(suite: string) {
    if (!this.series.size) throw new Error('No performance measurements were recorded.')
    const processors = cpus()
    const metrics: Record<string, Metric> = {}
    for (const [name, series] of [...this.series].sort(([a], [b]) => a.localeCompare(b)))
      metrics[name] = summarize(series.unit, series.samples)
    for (const [pair, { subject, reference }] of this.pairs) {
      const left = required(metrics[subject], subject)
      const right = required(metrics[reference], reference)
      if (left.unit !== right.unit || left.samples.length !== right.samples.length)
        throw new Error('The paired series differ for ' + subject)
      const ratios = left.samples.map((sample, index) => {
        const control = required(right.samples[index], reference)
        return left.unit === 'ops/s' ? control / sample : sample / control
      })
      metrics[pair] = summarize('ratio', ratios)
    }
    const comparative = Object.keys(this.tools).length > 0
    return {
      schema: comparative ? 2 : 1,
      workload: {
        suite,
        runs: this.runs,
        replacements: this.replacements,
        platform: process.platform,
        arch: process.arch,
        cpu: processors[0]?.model ?? 'unknown',
        threads: processors.length,
        ...(comparative && {
          fixtures: this.fixtures,
          protocol: suite === 'compare' || suite === 'compare-build' ? 3 : 2,
        }),
      },
      versions: {
        plugin: version,
        bun: Bun.version,
        revision: Bun.revision,
        compiler: dependencies['@solidjs/compiler'],
        solid: devDependencies['solid-js'],
        web: devDependencies['@solidjs/web'],
        router: devDependencies['@solidjs/router'],
        playwright: devDependencies.playwright,
        ...this.browsers,
        ...this.tools,
      },
      created: new Date().toISOString(),
      ...(comparative && { evidence: this.evidence }),
      metrics,
    }
  }
}

type Report = ReturnType<Measurements['report']>

function previous(input: unknown, name: string, current: Metric) {
  if (
    !input ||
    typeof input !== 'object' ||
    !('unit' in input) ||
    input.unit !== current.unit ||
    !('samples' in input) ||
    !Array.isArray(input.samples) ||
    input.samples.length !== current.samples.length ||
    !input.samples.every((v: unknown): v is number => typeof v === 'number')
  )
    throw new TypeError('Incompatible baseline measurements for ' + name)
  const summary = summarize(current.unit, input.samples)
  if (
    !('median' in input) ||
    input.median !== summary.median ||
    !('p95' in input) ||
    input.p95 !== summary.p95
  )
    throw new TypeError('Inconsistent baseline summary for ' + name)
  return summary
}

function baselineTools(report: Report, baseline: object) {
  if (report.schema !== 2) return {}
  if (!('versions' in baseline) || !baseline.versions || typeof baseline.versions !== 'object')
    throw new TypeError('Missing baseline tool versions.')
  const versions = baseline.versions
  const previousVersions: Record<string, string> = {}
  for (const name of Object.keys(report.versions)) {
    const versionString: unknown = Reflect.get(versions, name)
    if (typeof versionString !== 'string' || !versionString.trim())
      throw new TypeError('Missing baseline version for ' + name)
    previousVersions[name] = versionString
  }
  return { previousVersions }
}

/** Permit version changes while keeping the workload, hardware, and number of samples comparable. */
export function compare(report: Report, baseline: unknown, tolerance: number) {
  if (!Number.isFinite(tolerance) || tolerance < 0 || tolerance >= 100)
    throw new RangeError('Tolerance must be a percentage from 0 up to 100, exclusive of 100.')
  if (
    !baseline ||
    typeof baseline !== 'object' ||
    !('schema' in baseline) ||
    baseline.schema !== report.schema ||
    !('workload' in baseline) ||
    !Bun.deepEquals(baseline.workload, report.workload, true) ||
    !('metrics' in baseline) ||
    !baseline.metrics ||
    typeof baseline.metrics !== 'object' ||
    !Bun.deepEquals(Object.keys(baseline.metrics).sort(), Object.keys(report.metrics).sort(), true)
  )
    throw new TypeError('Baseline schema, host, workload, or metric names differ.')
  const tools = baselineTools(report, baseline)
  const changes = []
  for (const [name, metric] of Object.entries(report.metrics)) {
    const before = previous(Reflect.get(baseline.metrics, name), name, metric)
    const lower = metric.unit !== 'ops/s'
    const limit = before.median * (1 + (lower ? tolerance : -tolerance) / 100)
    changes.push({
      name,
      unit: metric.unit,
      before: before.median,
      after: metric.median,
      limit,
      regression: lower ? metric.median > limit : metric.median < limit,
    })
  }
  return {
    tolerance,
    ...tools,
    changes,
    regressions: changes.filter((change) => change.regression).map((change) => change.name),
  }
}
