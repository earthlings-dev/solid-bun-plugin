import { createSignal } from 'solid-js'

import { capacity } from './seats'

/** The same signal updates the label and the native disabled property. */
export function SeatPicker() {
  const [remaining, setRemaining] = createSignal<number>(capacity)

  return (
    <button
      type="button"
      disabled={remaining() === 0}
      onClick={() => setRemaining((n) => Math.max(0, n - 1))}
    >
      Reserve · {remaining()} left
    </button>
  )
}
