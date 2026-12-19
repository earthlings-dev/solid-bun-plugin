import { page } from './page'
import { SeatPicker } from './SeatPicker'

/** Start a fresh picker for each request and load its matching browser bundle. */
export function seatPage() {
  return page(() => <SeatPicker />)
}
