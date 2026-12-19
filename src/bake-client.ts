/// <reference lib="dom" />
import { route } from 'bun:bake/client'

/** Hydrate the same route and inner-first layout list that rendered the document. */
import { hydrate } from '@solidjs/web'

import { bakeView, type Parameters as RouteParams } from './bake-view'

const root = document.getElementById('root')
if (!root || !route) throw new Error('Missing the Bake hydration root or route.')
const params = JSON.parse(root.getAttribute('data-params') ?? '{}') as RouteParams
const [page, layouts] = await Promise.all([route.page(), route.layouts()])
if (!page) throw new Error('Missing the selected page module.')
hydrate(() => bakeView(page, layouts, params), root)
