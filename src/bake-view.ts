/** Use Bake's inner-first layout order in both rendering environments. */
import { createComponent, type JSX } from '@solidjs/web'

export type Parameters = Record<string, string | string[]>
export interface PageModule {
  default: (props: { params: Parameters; children?: JSX.Element }) => JSX.Element
}

/** Evaluate the child inside the layout so context providers cover the page. */
export function bakeView(page: PageModule, layouts: readonly PageModule[], params: Parameters) {
  function at(index: number): JSX.Element {
    const layout = layouts[index]
    if (!layout) return createComponent(page.default, { params })
    return createComponent(layout.default, {
      params,
      get children() {
        return at(index - 1)
      },
    })
  }
  return at(layouts.length - 1)
}
