/**
 * Solid passes a Vite hot object to its refresh runtime. Bun only accepts direct hot operations.
 * Bind the generated expressions through Bun's parser before adding those operations to this module.
 */
export function adaptRefresh(code: string, loader: 'js' | 'ts'): string {
  let name = '__solidHot'
  while (code.includes(name)) name += '_'
  const transpiler = new Bun.Transpiler({ loader, define: { 'import.meta.hot': name } })
  const module = transpiler.transformSync(code)
  // A replaced module may stop registering components. Only the next evaluation can confirm that it accepted.
  return `const ${name} = import.meta.hot && {
    data: import.meta.hot.data,
    accept(callback) {
      if (!callback) return
      const data = import.meta.hot.data
      data.solidAccepted = true
      import.meta.hot.dispose(() => { data.solidAccepted = false })
      import.meta.hot.accept(next => {
        if (data.solidAccepted) callback(next)
        else globalThis.location.reload()
      })
    },
    dispose(callback) { import.meta.hot.dispose(callback) },
    invalidate() { globalThis.location.reload() }
  };
  ${module}`
}
