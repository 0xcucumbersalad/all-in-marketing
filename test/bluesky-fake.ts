import { Buffer } from 'node:buffer'
import type { BlueskyCredentials } from '../src/worker/platforms/bluesky-api'
import type { Fetcher, PublishJob, PublishMedia } from '../src/worker/platforms/types'

export const DID = 'did:plc:northside'
export const PDS = 'https://oyster.us-east.host.bsky.network'

export interface Call {
  url: URL
  /** The XRPC method, or the whole URL for a web page. */
  name: string
  verb: string
  headers: Headers
  /** Parsed when it was JSON. */
  body: any
}

type Answer = Response | Error | [status: number, body: unknown]
type Handler = (call: Call) => Answer | Promise<Answer>

/** Answers from `handlers`, keyed by XRPC method or full URL, and records every request. */
export function fakeNetwork(handlers: Record<string, Handler>) {
  const calls: Call[] = []
  const fetch: Fetcher = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    const name = url.pathname.startsWith('/xrpc/') ? url.pathname.slice(6) : url.href
    const headers = new Headers(init?.headers)
    const isJson = headers.get('content-type') === 'application/json'
    const call: Call = { url, name, verb: init?.method ?? 'GET', headers, body: isJson ? JSON.parse(String(init?.body)) : init?.body }
    calls.push(call)
    const handler = handlers[name]
    if (!handler) throw new Error(`Unexpected request: ${name}`)
    const answer = await handler(call)
    if (answer instanceof Error) throw answer
    return answer instanceof Response ? answer : Response.json(answer[1], { status: answer[0] })
  }
  return { fetch, calls, names: () => calls.map((call) => call.name), sent: (name: string) => calls.filter((call) => call.name === name) }
}

export const jwt = (claims: Record<string, unknown>) => `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`

export const credentials: BlueskyCredentials = { did: DID, service: 'https://bsky.social', pds: PDS, accessJwt: 'access', refreshJwt: 'refresh' }

export const didDoc = { id: DID, service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: PDS }] }

export const blob = (link: string, mimeType = 'image/jpeg', size = 10) => ({ $type: 'blob', ref: { $link: link }, mimeType, size })

export function media(overrides: Partial<PublishMedia> = {}): PublishMedia {
  const bytes = new Uint8Array(overrides.bytes ?? 10).map((_, i) => i % 251)
  return {
    kind: 'image',
    mime: 'image/jpeg',
    filename: 'ride.jpg',
    bytes: bytes.length,
    width: 1200,
    height: 800,
    durationMs: null,
    alt: '',
    publicUrl: 'https://runsheet.example.com/m/ride.jpg',
    read: async (offset, length) => bytes.slice(offset, offset + length).buffer,
    stream: async () => new Blob([bytes]).stream(),
    ...overrides,
  }
}

/** A job that keeps its state the way the queue consumer does. */
export function job(fetch: Fetcher, overrides: Partial<PublishJob<BlueskyCredentials>> = {}) {
  const saved: Record<string, unknown>[] = []
  const value: PublishJob<BlueskyCredentials> = {
    env: {} as Env,
    fetch,
    channel: { id: 'ch1', externalId: DID, handle: '@northside.bsky.social' },
    credentials,
    text: 'Sunday ride leaves at nine.',
    media: [],
    options: {},
    state: null,
    saveState: async (state) => {
      saved.push(structuredClone(state))
    },
    ...overrides,
  }
  return { job: value, saved }
}
