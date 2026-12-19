import { App } from './App'
import { page } from './page'

/** Route each request with its own URL before hydrating the same location in the browser. */
export function seatPage(request: Request) {
  return page(() => <App url={request.url} />)
}
