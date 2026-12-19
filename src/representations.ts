/** Each public URL has one identity representation and up to two smaller encodings. */
export interface PublicFile {
  url: string
  type: string
  data: string
  br?: string
  gzip?: string
}

type Coding = 'br' | 'gzip' | 'identity'

/** A malformed weight cannot opt a client into a coding through a wildcard. */
function weights(header: string) {
  const scores = new Map<string, number>()
  for (const field of header.toLowerCase().split(',')) {
    const [token, ...parameters] = field.trim().split(';')
    const name = token?.trim()
    if (!name) continue
    const weight = parameters
      .join(';')
      .trim()
      .match(/^q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/)
    scores.set(name === 'x-gzip' ? 'gzip' : name, parameters.length ? Number(weight?.[1] ?? 0) : 1)
  }
  return scores
}

/** Prefer Brotli on ties. An implicit identity is the fallback unless the client excluded it. */
function negotiate(header: string | null, available: readonly Coding[]) {
  if (!header) return 'identity'
  const scores = weights(header)
  const wildcard = scores.get('*')
  let best = scores.get('identity') ?? 0
  let selected: Coding | undefined
  if (best > 0 || (!scores.has('identity') && wildcard !== 0)) selected = 'identity'
  for (const coding of available) {
    const score = scores.get(coding) ?? wildcard ?? 0
    if (score > 0 && (score > best || (score === best && selected === 'identity'))) {
      best = score
      selected = coding
    }
  }
  return selected
}

function representation(data: string, coding: Coding, type: string) {
  const bytes = Uint8Array.fromBase64(data)
  const body = new Blob([bytes])
  const tag = '"' + coding + '-' + Bun.CryptoHasher.hash('sha256', bytes, 'hex') + '"'
  const headers = {
    'Cache-Control': 'public, max-age=31536000, immutable',
    Vary: 'Accept-Encoding',
    ETag: tag,
    'Content-Type': type,
    'Content-Length': String(body.size),
    ...(coding !== 'identity' && { 'Content-Encoding': coding }),
  }
  return (request: Request) => {
    const condition = request.headers.get('if-none-match')
    const fresh = condition?.split(',').some((part) => {
      const validator = part.trim()
      return validator === '*' || validator === tag || validator === 'W/' + tag
    })
    if (fresh) return new Response(null, { status: 304, headers })
    return new Response(request.method === 'HEAD' ? null : body, { headers })
  }
}

/** Direct Bun routes and requests through a revision share one selection and validator check. */
export function assetRoute(file: PublicFile) {
  const variants = {
    identity: representation(file.data, 'identity', file.type),
    br: file.br && representation(file.br, 'br', file.type),
    gzip: file.gzip && representation(file.gzip, 'gzip', file.type),
  }
  const available = (['br', 'gzip'] as const).filter((key) => variants[key])
  return (request: Request) => {
    if (request.method !== 'GET' && request.method !== 'HEAD')
      return Promise.resolve(new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } }))
    const coding = negotiate(request.headers.get('accept-encoding'), available)
    const respond = coding && variants[coding]
    return Promise.resolve(
      respond
        ? respond(request)
        : new Response(null, {
            status: 406,
            headers: { Vary: 'Accept-Encoding' },
          }),
    )
  }
}
