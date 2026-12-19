'use server'

import { reserve } from './inventory'

/** Any caller can send arbitrary arguments. Reject them before touching the inventory. */
export function reserveSeats(count: number) {
  if (!Number.isSafeInteger(count) || count < 1)
    return Promise.resolve(new Response('Invalid seat count.', { status: 400 }))
  return Promise.resolve(reserve(count))
}
