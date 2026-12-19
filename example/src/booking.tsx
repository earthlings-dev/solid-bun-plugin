import { render } from '@solidjs/web'
import { createSignal } from 'solid-js'

import { reserveSeats } from './reservations'
import { root } from './root'

function Booking() {
  const [status, setStatus] = createSignal('Ready')
  const [busy, setBusy] = createSignal(false)
  async function book() {
    setBusy(true)
    try {
      const remaining = await reserveSeats(1)
      setStatus(remaining instanceof Response ? await remaining.text() : `${remaining} left`)
    } catch {
      setStatus('Reservation failed')
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <button disabled={busy()} onClick={book}>
        Reserve
      </button>
      <output>{status()}</output>
    </>
  )
}

render(() => <Booking />, root)
