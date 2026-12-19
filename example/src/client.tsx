import { render } from '@solidjs/web'

import { root } from './root'
import { SeatPicker } from './SeatPicker'

/** Release the application when the host removes the root. */
export const dispose = render(() => <SeatPicker />, root)
