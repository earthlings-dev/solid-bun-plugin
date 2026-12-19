/** Declare reads on both sides before the first request reaches the dispatcher. */
import { formAction, liveQuery, query } from '@solidjs/router'

import { book, readSeats, watchSeats } from './operations'
export const seats = query(readSeats, 'available')
export const changes = liveQuery(watchSeats, 'inventory')
export const reserveAction = formAction(book)
