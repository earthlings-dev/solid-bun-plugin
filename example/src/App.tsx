import { createRouter } from '@solidjs/router'

import { SeatPicker } from './SeatPicker'

const Router = createRouter({
  routes: [
    { path: '/', component: () => <h1>Box office</h1> },
    { path: '/seats', component: SeatPicker },
  ],
})

/** The server supplies the URL. The browser reads its current history entry. */
export function App(props: { url?: string }) {
  return (
    <Router {...props}>
      {(page) => (
        <>
          <nav>
            <a href="/">Home</a>
            <a href="/seats">Seats</a>
          </nav>
          {page.children}
        </>
      )}
    </Router>
  )
}
