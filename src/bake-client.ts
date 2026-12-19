/// <reference lib="dom" />
import { route } from 'bun:bake/client'

import { hydrate } from '@solidjs/web'

import { bakeView, type PageModule, type Parameters as RouteParams } from './bake-view'

/** A Bake page and every enclosing layout must export a component. */
function componentModule(module: unknown): module is PageModule {
  return !!module && typeof module === 'object' && 'default' in module && typeof module.default === 'function'
}

/** Validate the route parameters serialized in the server document before hydration. */
function routeParameters(input: unknown): input is RouteParams {
  return (
    typeof input === 'object' &&
    input !== null &&
    !Array.isArray(input) &&
    Object.values(input).every(
      (value: unknown) =>
        typeof value === 'string' ||
        (Array.isArray(value) && value.every((part: unknown) => typeof part === 'string')),
    )
  )
}

const root = document.getElementById('root')
if (!root || !route) throw new Error('Missing the Bake hydration root or route.')
const params: unknown = JSON.parse(root.getAttribute('data-params') ?? '{}')
if (!routeParameters(params)) throw new TypeError('Invalid Bake route parameters.')
const [page, layouts] = await Promise.all([route.page(), route.layouts()])
if (!componentModule(page) || !layouts.every(componentModule))
  throw new Error('Missing a Bake page or layout component.')
hydrate(() => bakeView(page, layouts, params), root)
