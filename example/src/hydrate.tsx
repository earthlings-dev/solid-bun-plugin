import { hydrate } from '@solidjs/web'

import { root } from './root'
import { SeatPicker } from './SeatPicker'

/** Attach to the server's existing button. The host owns the disposer. */
export const dispose = hydrate(() => <SeatPicker />, root, { renderId: 'seats' })
