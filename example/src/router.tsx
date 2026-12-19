import { hydrate } from '@solidjs/web'

import { App } from './App'
import { root } from './root'

/** Attach the shared layout and route to their server markup. */
export const dispose = hydrate(() => <App />, root, { renderId: 'seats' })
