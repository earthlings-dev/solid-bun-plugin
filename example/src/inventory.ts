/** Keep inventory in the server process so two tabs share the remaining seats. */
let available = 2
export function reserve(count: number) {
  if (count > available) throw new Error('Not enough seats in server inventory.')
  available -= count
  return available
}
