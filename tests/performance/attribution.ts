/** Attribute uncompressed bytes to generated map spans. Compressed bytes only have meaning per file. */
import type { SourceMapPayload } from 'node:module'

import { decode } from '@jridgewell/sourcemap-codec'
import { parseAst } from 'vite'

import { required } from '../project'

interface Span {
  start: number
  end: number
  names: string[]
  bytes: number
}

function aliases(
  statement: ReturnType<typeof parseAst>['body'][number],
  alias: (local: string, name: string) => void,
) {
  if (statement.type !== 'ExportNamedDeclaration' || statement.source) return
  for (const spec of statement.specifiers) {
    if ('name' in spec.local && 'name' in spec.exported) alias(spec.local.name, spec.exported.name)
  }
}

function declarations(text: string) {
  const ranges: Span[] = []
  const names = new Map<string, string[]>()
  function alias(local: string, name: string) {
    const list = names.get(local) ?? []
    if (!list.includes(name)) list.push(name)
    names.set(local, list)
  }
  const locals = new Map<string, { start: number; end: number }>()
  for (const statement of parseAst(text).body) {
    const exported = statement.type === 'ExportNamedDeclaration'
    aliases(statement, alias)
    const node = exported || statement.type === 'ExportDefaultDeclaration' ? statement.declaration : statement
    if (!node) continue
    if (node.type === 'VariableDeclaration') {
      for (const item of node.declarations) {
        if (item.id.type !== 'Identifier') continue
        locals.set(item.id.name, item)
        if (exported) alias(item.id.name, item.id.name)
      }
    } else if ((node.type === 'FunctionDeclaration' || node.type === 'ClassDeclaration') && node.id) {
      locals.set(node.id.name, node)
      if (exported) alias(node.id.name, node.id.name)
      if (statement.type === 'ExportDefaultDeclaration') alias(node.id.name, 'default')
    }
  }
  for (const [local, node] of locals) {
    const labels = names.get(local)
    if (labels) ranges.push({ names: labels, start: node.start, end: node.end, bytes: 0 })
  }
  return ranges.sort((a, b) => a.start - b.start)
}

/** A barrel can re-export a binding without contributing any code. Credit the defining module. */
function owner(path: string, text: string) {
  const normalized = path.replaceAll('\\', '/')
  const name = normalized.split('node_modules/').at(-1) ?? normalized
  const solid = /^(?:@solidjs\/|solid-js\/)/.test(name)
  const id = solid ? name : '<application>'
  const ranges = solid ? declarations(text) : []
  const offsets = [0]
  for (const match of text.matchAll(/\n/g)) offsets.push(match.index + 1)
  return { id, bytes: 0, ranges, offsets }
}

function credit(ranges: Span[], position: number, count: number) {
  let low = 0
  let high = ranges.length
  while (low < high) {
    const middle = (low + high) >>> 1
    const range = required(ranges[middle], 'declaration')
    if (position < range.start) high = middle
    else if (position >= range.end) low = middle + 1
    else {
      range.bytes += count
      return
    }
  }
}

export function attribute(code: string, map: SourceMapPayload) {
  const modules = map.sources.map((path, i) =>
    owner(required(path, 'source path'), required(map.sourcesContent[i], 'source contents')),
  )
  const lines = decode(map.mappings)
  let accounted = 0
  for (const [row, line] of code.split('\n').entries()) {
    const segments = lines[row] ?? []
    for (const [i, segment] of segments.entries()) {
      if (segment.length === 1) continue
      const [column, index, sourceRow, sourceColumn] = segment
      const end = segments[i + 1]?.[0] ?? line.length
      if (end < column || end > line.length) throw new Error('A map segment exceeds its generated line.')
      const count = Buffer.byteLength(line.slice(column, end))
      const item = required(modules[index], 'mapped module')
      item.bytes += count
      accounted += count
      const position = required(item.offsets[sourceRow], 'original line') + sourceColumn
      credit(item.ranges, position, count)
    }
  }
  const unmapped = Buffer.byteLength(code) - accounted
  const records = modules.map(({ id, bytes, ranges }) => ({
    id,
    bytes,
    retained: ranges
      .filter((range) => range.bytes)
      .map(({ names, bytes: weight }) => ({ names, bytes: weight })),
    withoutSpan: ranges.filter((range) => !range.bytes).flatMap((range) => range.names),
  }))
  if (!records.some((item) => item.id.startsWith('@solidjs/signals/') && item.bytes))
    throw new Error('No generated code maps to the Solid signals runtime.')
  return { unmapped, modules: records.sort((a, b) => b.bytes - a.bytes) }
}
