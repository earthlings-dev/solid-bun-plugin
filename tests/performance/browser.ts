/** Measure inside the page so process startup and driver polling cannot inflate the hydration duration. */
import { chromium } from 'playwright'

import { chromiumView, webkitView } from '../../browser/drivers'
import type { View } from '../../browser/view'
import { project, required, serve } from '../project'
import { graph, sizes } from './build'
import { type Measurements, now, repeat } from './measure'
import {
  type Builder,
  builders,
  buildTarget,
  graphSizes,
  prepareOffice,
  type Project,
  startHost,
  startVite,
} from './targets'
import { execute, type Toolchain } from './toolchain'

type Engine = 'chromium' | 'webview'
type Open = () => Promise<View>

/** Run the real client entry between the start measurement and Solid's hydration completion callback. */
async function instrument(app: Project, capacity: number, comparison: boolean) {
  await app.write('src/seats.ts', `export const capacity=${capacity}`)
  if (comparison) await app.write('src/evaluation.ts', 'export const evaluation=performance.now()')
  const path = 'src/full-client.tsx'
  const client = await Bun.file(app.path(path)).text()
  await app.write(
    path,
    `${comparison ? "import {evaluation} from './evaluation'" : ''}
    import {onHydrationEnd} from 'solid-js'
    const original=document.querySelector('#root button')
    const begin=performance.now()
    ${client}
    window.benchmark=new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('Hydration timeout')),5000)
      onHydrationEnd(()=>{
        const end=performance.now()
        const finish=()=>requestAnimationFrame(()=>requestAnimationFrame(()=>{
          clearTimeout(timer)
          const nav=performance.getEntriesByType('navigation')[0]
          const legacy=performance.timing
          if(!original || original!==document.querySelector('#root button'))return reject(new Error('Lost the SSR button'))
          resolve({
            ${comparison ? 'scriptEvaluation:begin-evaluation,' : ''}
            firstByte:nav?.responseStart ?? legacy.responseStart-legacy.navigationStart,
            load:nav?.loadEventEnd ?? legacy.loadEventEnd-legacy.navigationStart,
            hydration:end-begin,
            navigationToHydration:end,
            frame:performance.now(),
          })
        }))
        if(document.readyState==='complete') finish()
        else window.addEventListener('load',finish,{once:true})
      })
    })
    window.original=original`,
  )
}

function check(view: View) {
  if (view.errors.length) throw new Error(view.errors.join('\n'))
}

function observe(expression: string) {
  return `new Promise((resolve,reject)=>{
    const end=performance.now()+5000
    function read(){
      if(${expression})resolve(true)
      else if(performance.now()>end)reject(new Error('Timed out waiting for the page'))
      else requestAnimationFrame(read)
    }
    read()
  })`
}

/** Start the timer on the trusted click. Finish in the DOM observer, before the driver reads the result. */
async function submit(view: View, count: number) {
  await view.read(`window.submission=new Promise((resolve,reject)=>{
    window.original.addEventListener('click',event=>{
      if(!event.isTrusted)return reject(new Error('Expected a native click'))
      const start=performance.now()
      const timer=setTimeout(()=>{observer.disconnect(); reject(new Error('Submission timeout'))},5000)
      const observer=new MutationObserver(()=>{
        if(document.querySelector('#live')?.textContent!=='${count} left' ||
            document.querySelector('#submissions')?.textContent!=='1 submitted')return
        observer.disconnect()
        clearTimeout(timer)
        if(window.original!==document.querySelector('button')) return reject(new Error('Replaced the server node'))
        resolve(performance.now()-start)
      })
      observer.observe(document.body,{childList:true,characterData:true,subtree:true})
    },{once:true})
  }),true`)
  await view.click('button')
  const elapsed = await view.read('window.submission')
  if (typeof elapsed !== 'number') throw new Error('Missing first submission timing.')
  return elapsed
}

/** WebKit has no CDP heap counter. Only attribute RSS when one new WebContent process appeared. */
export function webProcesses(output: string) {
  const result = new Map<string, number>()
  for (const line of output.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(?:.*\/)?com\.apple\.WebKit\.WebContent(?:\s.*)?$/.exec(line)
    if (match?.[1] && match[2]) result.set(match[1], Number(match[2]) * 1024)
  }
  return result
}

async function processes() {
  return webProcesses(await execute(import.meta.dir, ['ps', '-axo', 'pid=,rss=,comm=']))
}

export function webMemory(before: Map<string, number>, after: Map<string, number>) {
  const fresh = [...after].filter(([pid]) => !before.has(pid))
  if (fresh.length !== 1) throw new Error(`Expected one new WebKit renderer. Found ${fresh.length}.`)
  return required(fresh[0], 'WebKit renderer')[1]
}

async function userAgentFor(view: View, engine: Engine) {
  const userAgent = await view.read('navigator.userAgent')
  if (
    typeof userAgent !== 'string' ||
    !userAgent.includes('AppleWebKit') ||
    userAgent.includes('Chrome/') !== (engine === 'chromium')
  )
    throw new Error('The browser does not match ' + engine)
  return userAgent
}

async function loading(
  metrics: Measurements,
  engine: Engine,
  open: Open,
  comparison?: { builder: Builder; tools: Toolchain },
) {
  metrics.progress(`Measuring fresh ${engine} page loads, hydration, and the first submission`)
  await using app = await project()
  const capacity = metrics.runs + 2
  if (comparison) await prepareOffice(app)
  else await app.copyExample()
  await instrument(app, capacity, !!comparison)
  if (comparison) await buildTarget(app, comparison.tools, comparison.builder, 'office')
  const prefix = comparison ? engine + '.' + comparison.builder : engine
  await using server = comparison
    ? await startHost(app, comparison.tools, comparison.builder)
    : await serve(app.dir, 'full.ts')
  await repeat(metrics.runs, async (index) => {
    const before = comparison && engine === 'webview' ? await processes() : undefined
    await using view = await open()
    await view.visit(server.url + 'seats')
    metrics.browsers[engine] = await userAgentFor(view, engine)
    const result = await view.read('window.benchmark')
    if (!result || typeof result !== 'object') throw new Error('Missing browser timing observations.')
    for (const key of [
      'firstByte',
      'load',
      'hydration',
      'navigationToHydration',
      'frame',
      ...(comparison ? ['scriptEvaluation'] : []),
    ]) {
      const elapsed: unknown = Reflect.get(result, key)
      if (
        typeof elapsed !== 'number' ||
        !Number.isFinite(elapsed) ||
        elapsed < 0 ||
        (key === 'load' && !elapsed)
      )
        throw new Error('Invalid page timing for ' + key)
      if (index) metrics.record(`${prefix}.${key}`, 'ms', elapsed)
    }
    const latency = await submit(view, capacity - index - 1)
    if (index) metrics.record(prefix + '.clickToUpdate', 'ms', latency)
    if (comparison) {
      const memory = before
        ? webMemory(before, await processes())
        : await required(view.heapUsage, 'Chromium heap sample')()
      if (!(memory > 0)) throw new Error('The renderer returned no memory usage.')
      if (index) metrics.record(prefix + (before ? '.rendererRSS' : '.usedJSHeap'), 'bytes', memory)
    }
    check(view)
  })
}

export async function developmentGraph(app: Project, size: number) {
  const edit = await graph(app, size)
  await app.write('index.html', await Bun.file(app.path('dev.html')).text())
  await app.write('src/SeatPicker.tsx', "export {Lineup as SeatPicker} from './Lineup'")
  await app.write('instrumented-solid.ts', await Bun.file(app.path('solid-client.ts')).text())
  await app.write(
    'solid-client.ts',
    `import base from './instrumented-solid'
    export default {name:base.name,setup(build){
      return base.setup(Object.create(build,{onLoad:{value(filter,load){
        return build.onLoad(filter,async request=>{
          const start=Bun.nanoseconds()
          const result=await load(request)
          const ns=Bun.nanoseconds()-start
          if(result?.contents && /\\/picker[0-9]+\\.tsx$/.test(request.path))
            console.error('compiled-leaf',request.path.split('/').pop(),String(ns))
          return result
        })
      }}}))
    }}`,
  )
  return edit
}

async function incremental(
  metrics: Measurements,
  engine: Engine,
  open: Open,
  size: number,
  comparison?: { builder: Builder; tools: Toolchain },
) {
  const prefix = comparison ? engine + '.' + comparison.builder : engine
  metrics.progress(`Measuring ${prefix} hot edits in a graph of ${size} components`)
  await using app = await project()
  const edit = await developmentGraph(app, size)
  const vite = comparison?.builder === 'vite'
  await using server = vite
    ? await startVite(app, comparison.tools)
    : await serve(app.dir, 'dev.ts', '--refresh')
  await using view = await open()
  await view.visit(server.url)
  await view.read(observe(`document.querySelectorAll('#lineup button').length>=${size}`))
  if (new Set(server.logs().match(/compiled-leaf picker\d+\.tsx/g)).size !== size)
    throw new Error('The initial browser build omitted a picker.')
  await view.fill('input', 'Original')
  await view.read("window.sibling=document.querySelector('input'),true")
  await repeat(metrics.runs, async (index) => {
    // Vite's watcher coalesces writes to the same file for 50 ms. Start each isolated edit after that window.
    if (comparison && index) await Bun.sleep(60)
    const before = server.logs().length
    const start = now()
    await edit(index)
    await view.read(`new Promise((resolve,reject)=>{
      const done=()=>document.querySelector('#lineup button')?.textContent.includes('Edited-${index}-')
      if(done())return resolve(true)
      const timer=setTimeout(()=>{observer.disconnect();reject(new Error('Hot edit timeout'))},5000)
      const observer=new MutationObserver(()=>{if(done()){clearTimeout(timer);observer.disconnect();resolve(true)}})
      observer.observe(document.body,{childList:true,characterData:true,subtree:true})
    })`)
    const elapsed = now() - start
    const logged = [
      ...server
        .logs()
        .slice(before)
        .matchAll(/compiled-leaf (picker\d+\.tsx)(?: (\d+))?/g),
    ]
    const edited = logged.find((match) => match[1] === 'picker0.tsx')
    if (!edited) throw new Error('Missing invalidation of the edited picker.')
    if (
      !(await view.read(
        "window.sibling===document.querySelector('input') && document.querySelector('output').textContent==='Original'",
      ))
    )
      throw new Error('The browser reloaded during the edit.')
    check(view)
    if (index) {
      metrics.record(`${prefix}.edit.${size}.writeToDOM`, 'ms', elapsed)
      if (!vite) metrics.record(`${prefix}.edit.${size}.compile`, 'ms', Number(edited[2]) / 1e6)
      metrics.record(`${prefix}.edit.${size}.invalidated`, 'modules', logged.length)
    }
  })
}

export async function browser(metrics: Measurements, engine: Engine, tools?: Toolchain) {
  metrics.progress('Opening ' + engine)
  const instance = engine === 'chromium' ? await chromium.launch() : undefined
  const open = instance ? () => chromiumView(instance) : webkitView
  try {
    if (!tools) {
      await loading(metrics, engine, open)
      for (const size of sizes) await incremental(metrics, engine, open, size)
      return
    }
    const pair = (key: string) => metrics.pair(`${engine}.bun.${key}`, `${engine}.vite.${key}`)
    for (const builder of builders) {
      metrics.progress(`Loading the ${builder} deployment in ${engine}`)
      await loading(metrics, engine, open, { builder, tools })
    }
    for (const key of [
      'firstByte',
      'load',
      'navigationToHydration',
      'frame',
      'clickToUpdate',
      engine === 'chromium' ? 'usedJSHeap' : 'rendererRSS',
    ])
      pair(key)
    for (const [i, size] of graphSizes.entries()) {
      for (const builder of i % 2 ? builders.toReversed() : builders)
        await incremental(metrics, engine, open, size, { builder, tools })
      for (const key of ['writeToDOM', 'invalidated']) pair(`edit.${size}.${key}`)
    }
  } finally {
    await instance?.close()
  }
}
