import { useSubmissions } from '@solidjs/router'
import { createMemo } from 'solid-js'

import { changes, reserveAction, seats } from '../data'
import './seats.css'

/** Compare the value delivered by the action with the live stream shared by all viewers. */
export default function Seats() {
  const available = createMemo(() => seats())
  const live = createMemo(() => changes())
  const submissions = useSubmissions(reserveAction)
  return (
    <section>
      <h1>Reservations</h1>
      <form method="post" enctype="multipart/form-data" action={reserveAction}>
        <input type="hidden" name="count" value="1" />
        <button type="submit" disabled={live() === 0}>
          Reserve
        </button>
      </form>
      <output id="live">{live()} left</output>
      <output id="query">Last checked · {available()}</output>
      <output id="submissions">{submissions.length} submitted</output>
    </section>
  )
}
