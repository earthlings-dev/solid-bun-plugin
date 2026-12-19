/** Both tools see the same physical components, route tree, server functions, and client entry. */
import { join } from 'node:path'

import { pageSource } from '../../src/discovery'
import { launch, type project } from '../project'
import { graph, sizes } from './build'
import { execute, type Toolchain } from './toolchain'

/** Allow the external map's trailing debug ID only when every executable byte still agrees. */
export function checkMappedScript(deployed: string, mapped: string, builder: Builder) {
  if (deployed === mapped) return
  const suffix = mapped.slice(deployed.length)
  if (mapped.startsWith(deployed) && /^\n?\/\/# debugId=[\da-f-]+\s*$/i.test(suffix)) return
  let i = 0
  while (i < mapped.length && deployed[i] === mapped[i]) i++
  throw new Error(`The ${builder} map build changed the script at character ${i}.`)
}

export type Project = Awaited<ReturnType<typeof project>>
export type Builder = 'bun' | 'vite'
export const graphSizes = [...sizes, 512]
export const builders = ['bun', 'vite'] as const

export function buildTarget(
  app: Project,
  tools: Toolchain,
  builder: Builder,
  mode: 'graph' | 'trace' | 'office',
  control?: 'standard' | 'unshaken',
) {
  const command =
    builder === 'bun'
      ? [process.execPath, join(import.meta.dir, 'bun-target.ts')]
      : [tools.node, join(import.meta.dir, 'vite.ts')]
  return execute(app.dir, [...command, mode, ...(control ? [control] : [])], 'production')
}

export function startHost(
  app: Project,
  tools: Toolchain,
  target: Builder | 'bunHttp' | 'nodeHttp' | 'fetch',
) {
  const executable = target === 'nodeHttp' || target === 'vite' ? tools.node : process.execPath
  const adapter = target === 'nodeHttp' || target === 'bunHttp' ? 'http' : target
  return launch(app.dir, [executable, join(import.meta.dir, 'host.ts'), adapter], false, 'production')
}

export function startVite(app: Project, tools: Toolchain, tooling = false) {
  return launch(
    app.dir,
    [tools.node, join(import.meta.dir, 'vite.ts'), tooling ? 'tooling' : 'dev'],
    false,
    'development',
  )
}

export async function prepareOffice(app: Project) {
  await app.copyExample()
  await app.write('routes.js', pageSource(app.path('src/pages'), app.dir))
  await app.write(
    'server.ts',
    `
    import manifest from 'virtual:solid-manifest'
    import {renderDocument} from 'office-document'
    import app from './src/full-server'
    export function render(request, context) {
      const script='<script type="module" src="'+context.clientEntry+'"></script>'
      return renderDocument(request,()=>app.render(request),manifest,script)
    }`,
  )
  await app.write(
    'register.ts',
    `
    import {configureServerFunctionsServer} from '@solidjs/web/server-functions/server'
    import app from './src/full-server'
    configureServerFunctionsServer(app.functions)`,
  )
  await app.write(
    'middleware.ts',
    `
    import app from './src/full-server'
    export default async ({request},next)=>{
      const path=new URL(request.url).pathname
      if(path.startsWith('/api/'))return app.api(request)
      if(path.startsWith('/_server/')){
        const admission=await app.authorize(request)
        return admission===true?next():new Response(null,{status:403})
      }
      return app.match(request.url)?next():new Response(null,{status:404})
    }`,
  )
}

export async function prepareGraph(app: Project, size: number) {
  const edit = await graph(app, size)
  await app.write(
    'src/mount.tsx',
    `import {render} from '@solidjs/web'
    import {root} from './root'
    import {Lineup} from './Lineup'
    render(()=><Lineup/>,root)`,
  )
  return edit
}
