/** Require Apple's WebKit renderer. The Chrome backend would duplicate the Chromium run. */
import { beforeAll, expect } from 'bun:test'

import { scenarios } from './behavior'
import type { View } from './view'

function open(): Promise<View> {
  const errors: string[] = []
  const view = new Bun.WebView({
    backend: 'webkit',
    console: (kind, ...values) => {
      if (kind === 'error') errors.push(values.join(' '))
    },
  })
  return Promise.resolve<View>({
    visit: async (url) => {
      await view.navigate(url)
    },
    reload: async () => {
      await view.reload()
    },
    click: async (selector) => {
      await view.click(selector, { timeout: 5000 })
    },
    fill: async (selector, value) => {
      await view.click(selector)
      await view.type(value)
    },
    read: (expression) => view.evaluate(expression),
    back: async () => {
      await view.goBack()
    },
    navigation: async (trigger) => {
      const loaded = Promise.withResolvers<void>()
      view.onNavigated = () => loaded.resolve()
      view.onNavigationFailed = (error) => loaded.reject(error)
      try {
        await Promise.all([loaded.promise, trigger()])
      } finally {
        view.onNavigated = null
        view.onNavigationFailed = null
      }
    },
    errors,
    [Symbol.asyncDispose]: () => Promise.resolve(view.close()),
  })
}

beforeAll(async () => {
  await using view = await open()
  await view.visit('about:blank')
  const userAgent = await view.read('navigator.userAgent')
  expect(userAgent).toContain('AppleWebKit')
  expect(userAgent).not.toContain('Chrome/')
})
scenarios(open)
