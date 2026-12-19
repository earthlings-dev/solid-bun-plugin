/** Give each run its own browser context, page errors, and cleanup. */
import type { Browser, Page } from 'playwright'

import type { View } from './view'

export async function chromiumTab(browser: Browser) {
  const context = await browser.newContext()
  const page = await context.newPage()
  page.setDefaultTimeout(5000)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  return { page, errors, [Symbol.asyncDispose]: () => context.close() }
}

export async function chromiumView(
  browser: Browser,
  hydrateButton?: (page: Page, url: string, script: string) => Promise<unknown>,
): Promise<View> {
  const client = await chromiumTab(browser)
  const { page } = client
  return {
    visit: async (url, holdScript) => {
      if (holdScript && hydrateButton) await hydrateButton(page, url, holdScript)
      else await page.goto(url)
    },
    reload: async () => {
      await page.reload()
    },
    click: (selector) => page.click(selector),
    fill: (selector, value) => page.fill(selector, value),
    read: (expression) => page.evaluate(expression),
    async heapUsage() {
      const session = await page.context().newCDPSession(page)
      try {
        return (await session.send('Runtime.getHeapUsage')).usedSize
      } finally {
        await session.detach()
      }
    },
    back: async () => {
      await page.goBack()
    },
    navigation: async (trigger) => {
      await Promise.all([page.waitForEvent('load'), trigger()])
    },
    errors: client.errors,
    [Symbol.asyncDispose]: client[Symbol.asyncDispose],
  }
}

export function webkitView(): Promise<View> {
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
