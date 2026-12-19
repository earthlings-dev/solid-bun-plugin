'use server'

import { respond } from '@solidjs/web'

import { count, observe, reserve } from './inventory'

/** Protect the mutation independently of the form that sends it. */
export function book(form: FormData): Promise<number | Response> {
  if (!(form instanceof FormData) || form.get('count') !== '1')
    return Promise.resolve(new Response('Invalid reservation', { status: 400 }))
  if (!count()) return Promise.resolve(new Response('Sold out', { status: 409 }))
  return Promise.resolve(respond(reserve(1), { revalidate: 'available' }))
}

export function readSeats() {
  return Promise.resolve(count())
}
export function watchSeats() {
  return observe()
}
