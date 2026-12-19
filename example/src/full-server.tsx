import { routerIntegration } from '@earthlings/solid-bun-plugin/router'
import type { ServerApplication } from '@earthlings/solid-bun-plugin/server'

import { Office, Router } from './full'
import { count } from './inventory'

export default {
  ...routerIntegration(Router),
  render: () => <Office />,
  // This local event is public. A private event needs request and resource authorization here and in book.
  authorize: () => true,
  api: (request) =>
    new URL(request.url).pathname === '/api/count'
      ? Response.json(count())
      : new Response(null, { status: 404 }),
} satisfies ServerApplication
