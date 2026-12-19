/** Exercise the actual formatter and type-aware rules against unsaved source in the plugin's project. */
import { expect, test } from 'bun:test'
import { resolve } from 'node:path'

function inspect(source: string, ...args: string[]) {
  const result = Bun.spawnSync([process.execPath, ...args], {
    cwd: resolve(import.meta.dir, '..'),
    stdin: new TextEncoder().encode(source),
    stdout: 'pipe',
    stderr: 'pipe',
  })
  if (result.exitCode !== 0 && result.exitCode !== 1) throw new Error(result.stderr.toString())
  return { status: result.exitCode, output: result.stdout.toString() }
}

function isReport(input: unknown): input is [{ messages: unknown[] }] {
  if (!Array.isArray(input) || input.length !== 1) return false
  const file: unknown = input[0]
  return !!file && typeof file === 'object' && 'messages' in file && Array.isArray(file.messages)
}

function lint(source: string) {
  const { status, output } = inspect(
    source,
    'lint',
    '--no-script',
    '--stdin',
    '--stdin-filename',
    'src/fixture.ts',
    '--format',
    'json',
    '--max-warnings',
    '0',
  )
  const report: unknown = JSON.parse(output)
  if (!isReport(report)) throw new Error('Expected a lint report for the selected TypeScript file.')
  return { status, messages: report[0].messages }
}

test('Bun formats imports and keeps a checked array read and a returned promise valid', () => {
  const source = `import { resolve, basename } from "node:path";\r\nexport function load(paths: string[]) { const input = paths[0]; if (!input) throw new Error("Missing input"); return Bun.file(resolve(basename(input))).text(); }\r\n`
  const formatted = inspect(source, 'fmt', '--stdin-filepath', 'src/fixture.ts')
  expect(formatted.status).toBe(0)
  expect(formatted.output).toContain("import { basename, resolve } from 'node:path'\n")
  expect(formatted.output).toContain("\n  if (!input) throw new Error('Missing input')\n")
  const result = lint(formatted.output)
  expect(result.status).toBe(0)
  expect(result.messages).toEqual([])
})

test('Bun reports unsafe narrowing, dropped work, implicit conversions, and process side effects', () => {
  const result = lint(`export function load(paths: string[], decoded: unknown) {
  const count = decoded as number
  void Bun.file(paths[0]!).text()
  process.env['MODE'] = 'production'
  delete Bun.env['DEBUG']
  console.log('seats ' + count)
}
`)
  expect(result.status).toBe(1)
  for (const [line, ruleId] of [
    [2, '@typescript-eslint/no-unsafe-type-assertion'],
    [3, '@typescript-eslint/no-non-null-assertion'],
    [3, '@typescript-eslint/no-floating-promises'],
    [4, 'no-restricted-syntax'],
    [5, 'no-restricted-syntax'],
    [6, 'no-console'],
    [6, '@typescript-eslint/restrict-plus-operands'],
  ] as const)
    expect(result.messages).toContainEqual(expect.objectContaining({ line, ruleId, severity: 2 }))
})
