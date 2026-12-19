import { pages } from '@earthlings/solid-bun-plugin/routes'
import { createRouter } from '@solidjs/router'
import { Loading } from 'solid-js'
import './shell.css'

export const Router = createRouter({ routes: pages })

export function Office() {
  return (
    <Router>
      {(page) => (
        <>
          <nav>
            <a href="/">Home</a>
            <a href="/seats">Seats</a>
          </nav>
          <Loading fallback={<p>Loading page</p>}>{page.children}</Loading>
        </>
      )}
    </Router>
  )
}
