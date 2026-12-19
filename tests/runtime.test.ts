/** A fresh VM distinguishes preload order from modules cached by the test runner. */
import { expect, test } from 'bun:test'

import { project } from './project'

async function run(cwd: string, ...args: string[]) {
  const child = Bun.spawn([process.execPath, ...args], { cwd, stdout: 'pipe', stderr: 'pipe' })
  const [exit, stdout, stderr] = await Promise.all([child.exited, child.stdout.text(), child.stderr.text()])
  return { exit, stdout, stderr }
}

const runtime = "import {registerSolid} from '@earthlings/solid-bun-plugin/runtime'"

test('browser export conditions alone do not supply a runtime DOM', async () => {
  await using app = await project()
  await app.write(
    'main.ts',
    `${runtime}
    registerSolid({generate:'dom'})`,
  )
  const result = await run(app.dir, '--conditions=browser', 'main.ts')
  expect(result.exit).not.toBe(0)
  expect(result.stderr).toContain('Install a DOM environment')
})

test('a preload compiles the entry and its static imports in a fresh process', async () => {
  await using app = await project()
  await app.copyExample()
  const command = ['--preload', './preload.ts', 'src/print.tsx']
  const result = await run(app.dir, ...command)
  expect(result.stderr).toBe('')
  expect(result.exit).toBe(0)
  expect(result.stdout).toContain('Reserve · 2 left')
  await app.write('src/SeatPicker.tsx', 'export const SeatPicker=()=><button on:click={()=>1}>Click</button>')
  const failed = await run(app.dir, ...command)
  expect(failed.exit).not.toBe(0)
  expect(failed.stderr).toContain('onClick')
  expect(failed.stderr).toContain('SeatPicker.tsx')
})

test('a test preload preserves module identity and another loader outside its roots', async () => {
  await using app = await project()
  await app.copyExample()
  await app.write('bunfig.toml', '[test]\npreload=["./preload.ts"]')
  await app.write('other.jsx', 'invalid jsx')
  await app.write(
    'preload.ts',
    `${runtime}
    registerSolid({generate:'ssr'})
    Bun.plugin({name:'other',setup(b){b.onLoad({filter:/other\\.jsx$/},()=>({contents:'export default 17',loader:'js'}))}})`,
  )
  await app.write(
    'render.test.ts',
    `import {test,expect} from 'bun:test'
    import {renderToString} from '@solidjs/web'
    import {SeatPicker} from './src/SeatPicker'
    import other from './other.jsx'
    test('render',async()=>{
      expect(SeatPicker).toBe((await import('./src/SeatPicker')).SeatPicker)
      expect(renderToString(SeatPicker)).toContain('Reserve · 2 left')
      expect(other).toBe(17)
    })`,
  )
  const result = await run(app.dir, 'test', 'render.test.ts')
  if (result.exit) throw new Error(result.stderr)
  expect(result.stderr).toContain('1 pass')
})

test('loading the runtime entry is inert and registration rejects a conflicting renderer', async () => {
  await using app = await project()
  await app.write('src/bad.jsx', 'invalid JSX')
  await app.write(
    'main.ts',
    `${runtime}
    import {expect} from 'bun:test'
    expect(()=>registerSolid({generate:'dom'})).toThrow('conditions')
    Bun.plugin({name:'earlier',setup(b){b.onLoad({filter:/bad\\.jsx$/},()=>({contents:'export default 32',loader:'js'}))}})
    registerSolid({generate:'ssr'})
    expect(()=>registerSolid({generate:'ssr'})).toThrow('already registered')
    expect((await import('./src/bad.jsx')).default).toBe(32)`,
  )
  const result = await run(app.dir, 'main.ts')
  expect(result.stderr).toBe('')
  expect(result.exit).toBe(0)
})
