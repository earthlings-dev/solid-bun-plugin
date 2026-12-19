/** Render the page and modules selected by the native Bake router. */
import { bakeView, type PageModule, type Parameters } from './bake-view'
import { streamPage } from './server'

interface RouteMetadata {
  pageModule: PageModule
  params: Parameters | null
  layouts: PageModule[]
  modules: string[]
  styles: string[]
  modulepreload: string[]
}

/** Bake's server entry. Pass only route parameters to the browser. */
export function render(request: Request, meta: RouteMetadata) {
  const params = meta.params ?? {}
  return streamPage(
    request,
    () => bakeView(meta.pageModule, meta.layouts, params),
    {
      scripts: meta.modules,
      styles: meta.styles,
      preloads: meta.modulepreload,
      manifest: {},
    },
    params,
  )
}
