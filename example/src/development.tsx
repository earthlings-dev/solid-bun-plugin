/** The note and picker have separate owners, so a picker edit can leave the note intact. */
import { render } from '@solidjs/web'
import { createSignal } from 'solid-js'

import { root } from './root'
import { SeatPicker } from './SeatPicker'

function Note() {
  const [note, setNote] = createSignal('')
  return (
    <label>
      Note
      <input onInput={(event) => setNote(event.currentTarget.value)} />
      <output>{note()}</output>
    </label>
  )
}

render(
  () => (
    <>
      <Note />
      <SeatPicker />
    </>
  ),
  root,
)
