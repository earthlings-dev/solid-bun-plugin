/** Keep inventory in the server process so two tabs share the remaining seats. */
import { capacity } from './seats'

let available = capacity
const clients = new Set<(count: number) => void>()
export function count() {
  return available
}

/** Send the latest value immediately. An unsubscribed client releases its pending read. */
export function observe(): AsyncIterable<number> {
  return {
    [Symbol.asyncIterator]() {
      let latest: number | undefined = available
      let pending: ((item: IteratorResult<number>) => void) | undefined
      let closed = false
      function send(value: number) {
        if (pending) {
          const next = pending
          pending = undefined
          next({ done: false, value })
        } else latest = value
      }
      clients.add(send)
      return {
        async next(): Promise<IteratorResult<number>> {
          if (closed) return { done: true, value: undefined }
          if (latest !== undefined) {
            const value = latest
            latest = undefined
            return { done: false, value }
          }
          return new Promise((resolve) => {
            pending = resolve
          })
        },
        return() {
          closed = true
          clients.delete(send)
          pending?.({ done: true, value: undefined })
          return Promise.resolve({ done: true as const, value: undefined })
        },
      }
    },
  }
}
export function reserve(quantity: number) {
  if (quantity > available) throw new Error('Not enough seats in server inventory.')
  available -= quantity
  for (const send of clients) send(available)
  return available
}
