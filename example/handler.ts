/** Load the selected export from a generated server bundle and check the response from each call. */
export async function loadHandler(path: string, name: 'default' | 'seatPage') {
  const module: unknown = await import(path)
  if (!module || typeof module !== 'object' || !Object.hasOwn(module, name))
    throw new TypeError(`Missing server export ${name}.`)
  const handler: unknown = Reflect.get(module, name)
  if (!acceptsRequest(handler)) throw new TypeError(`Expected a callable server export for ${name}.`)
  return async (request: Request) => {
    const response = await handler(request)
    if (!(response instanceof Response)) throw new TypeError(`Expected an HTTP response from ${name}.`)
    return response
  }
}

function acceptsRequest(value: unknown): value is (request: Request) => unknown {
  return typeof value === 'function'
}
