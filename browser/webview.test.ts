/** Require Apple's WebKit renderer. The Chrome backend would duplicate the Chromium run. */
import { beforeAll, expect } from 'bun:test'

import { scenarios } from './behavior'
import { webkitView as open } from './drivers'

beforeAll(async () => {
  await using view = await open()
  await view.visit('about:blank')
  const userAgent = await view.read('navigator.userAgent')
  expect(userAgent).toContain('AppleWebKit')
  expect(userAgent).not.toContain('Chrome/')
})
scenarios(open)
