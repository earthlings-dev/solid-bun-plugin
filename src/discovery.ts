/** Discover pages once per build. Generate literal imports so Bun can split and track each page. */
import { resolve } from 'node:path'

import type { BunPlugin } from 'bun'

import { moduleId } from './assets'
import { SolidError } from './diagnostics'

interface Directory {
  children: Map<string, Directory>
  page?: string
  layout?: string
}
function directory(): Directory {
  return { children: new Map() }
}

function segment(name: string) {
  const parameter = /^\[(\.\.\.)?([a-zA-Z_]\w*)\]$/.exec(name)
  if (parameter?.[2]) return (parameter[1] ? '*' : ':') + parameter[2]
  if (!/^[\w-]+$/.test(name)) throw new SolidError('check', 'Unsupported route segment ' + name)
  return name
}

/** Map index, named pages, [id], [...rest], and _layout to one nested route tree. */
export function pageSource(root: string, directoryRoot = process.cwd()) {
  const tree = directory()
  const glob = new Bun.Glob('**/*.{jsx,tsx}')
  const files = Array.from(glob.scanSync({ cwd: root, onlyFiles: true })).sort()
  for (const file of files) {
    const parts = file.replace(/\.[jt]sx$/, '').split('/')
    if (parts.some((name) => name.startsWith('_') && name !== '_layout')) continue
    const last = parts.at(-1)
    const layout = last === '_layout'
    if (layout || last === 'index') parts.pop()
    let current = tree
    for (const part of parts) {
      const key = segment(part)
      let child = current.children.get(key)
      if (!child) {
        if (/^[:*]/.test(key) && Array.from(current.children.keys()).some((name) => name[0] === key[0]))
          throw new SolidError('check', 'Ambiguous route ' + file)
        child = directory()
        current.children.set(key, child)
      }
      current = child
    }
    const slot = layout ? 'layout' : 'page'
    if (current[slot]) throw new SolidError('check', 'Duplicate route ' + file)
    current[slot] = moduleId(resolve(root, file), directoryRoot)
  }
  const config: string[] = []
  function component(id: string) {
    const specifier = JSON.stringify('./' + id)
    return `lazy(()=>import(${specifier}),undefined,${JSON.stringify(id)})`
  }
  function emit(dir: Directory, base: string): string[] {
    const children: string[] = []
    if (dir.page) {
      const sidecar = dir.page.replace(/\.[jt]sx$/, '.route.ts')
      let extra = ''
      if (configFiles.has(sidecar)) {
        const alias = `config${config.length}`
        config.push(`import ${alias} from ${JSON.stringify('./' + sidecar)}`)
        extra = `...${alias},`
      }
      children.push(
        `{${extra}path:${JSON.stringify(dir.layout ? '/' : base || '/')},component:${component(dir.page)}}`,
      )
    }
    for (const [name, child] of dir.children) {
      if (name.startsWith('*') && child.children.size)
        throw new SolidError('check', 'A catch-all route must be terminal.')
      children.push(...emit(child, (dir.layout ? '' : base) + '/' + name))
    }
    return dir.layout && children.length
      ? [
          `{path:${JSON.stringify(base || '/')},component:${component(dir.layout)},children:[${children.join(',')}]}`,
        ]
      : children
  }
  const configFiles = new Set(
    Array.from(new Bun.Glob('**/*.route.ts').scanSync({ cwd: root }), (file) =>
      moduleId(resolve(root, file), directoryRoot),
    ),
  )
  const routes = emit(tree, '')
  return `import {lazy} from 'solid-js'
    ${config.join('\n')}
    export const pages=[${routes.join(',')}]`
}

export function pageModules(root: string): BunPlugin {
  const contents = pageSource(root)
  return {
    name: 'solid-pages',
    setup(build) {
      build.onResolve({ filter: /^@earthlings\/solid-bun-plugin\/routes$/ }, () => ({
        path: 'pages',
        namespace: 'solid-pages',
      }))
      build.onLoad({ filter: /^pages$/, namespace: 'solid-pages' }, () => ({
        contents,
        loader: 'js',
        resolveDir: process.cwd(),
      }))
    },
  }
}
