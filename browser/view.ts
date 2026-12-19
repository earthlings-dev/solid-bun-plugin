/** Wait for DOM changes without assuming a specific renderer or automation protocol. */
import { expect } from 'bun:test'

export interface View extends AsyncDisposable {
  /** Chromium can hold the matching script until the server markup is parsed. */
  visit(url: string, holdScript?: string): Promise<void>
  reload(): Promise<void>
  click(selector: string): Promise<void>
  fill(selector: string, value: string): Promise<void>
  read(expression: string): Promise<unknown>
  heapUsage?(this: void): Promise<number>
  back(): Promise<void>
  navigation(trigger: () => Promise<unknown>): Promise<void>
  errors: string[]
}

export async function until(view: View, expression: string, expected: unknown = true) {
  const end = performance.now() + 2500
  let value: unknown
  do {
    value = await view.read(expression)
    if (value === expected) return
    if (view.errors.length) throw new Error(view.errors.join('\n'))
    await Bun.sleep(20)
  } while (performance.now() < end)
  expect({ expression, value, body: await view.read('document.body.innerText') }).toMatchObject({
    expression,
    value: expected,
  })
}
