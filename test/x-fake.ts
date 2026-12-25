import type { Fetcher, PublishJob, PublishMedia } from '../src/worker/platforms/types'
import type { XCredentials } from '../src/worker/platforms/x-api'

export interface Call {
  method: string
  url: URL
  headers: Headers
  body: BodyInit | null | undefined
}

type Reply = Response | Error | ((call: Call) => Response | Error | Promise<Response>)

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => Response.json(body, { status, headers })

/**
 * Answers like X. Routes are matched by "METHOD /path", with ids as `:id`. An
 * array is used up in order, then its last reply repeats. An Error is a
 * connection that dropped.
 */
export function fakeX(routes: Record<string, Reply | Reply[]>) {
  const calls: Call[] = []
  const used: Record<string, number> = {}

  const fetch = (async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(input)
    const call: Call = { method: init.method ?? 'GET', url, headers: new Headers(init.headers), body: init.body }
    calls.push(call)
    const key = `${call.method} ${url.pathname.replace(/\/upload\/\d+/, '/upload/:id')}`
    const route = routes[key]
    if (!route) throw new Error(`Unexpected request: ${key}`)
    const list = Array.isArray(route) ? route : [route]
    const turn = used[key] ?? 0
    used[key] = turn + 1
    const reply = list[Math.min(turn, list.length - 1)]!
    const result = typeof reply === 'function' ? await reply(call) : reply
    if (result instanceof Error) throw result
    return result.clone()
  }) as Fetcher

  const paths = () => calls.map((call) => `${call.method} ${call.url.pathname}`)
  const to = (end: string) => calls.filter((call) => call.url.pathname.endsWith(end))
  return { fetch, calls, paths, to }
}

export const bodyOf = (call: Call | undefined): unknown => JSON.parse(String(call?.body))

/** A file whose bytes are never all in memory: `reads` lists what was asked for. */
export function fakeMedia(over: Partial<PublishMedia> = {}) {
  const reads: [offset: number, length: number][] = []
  const media: PublishMedia = {
    kind: 'image',
    mime: 'image/jpeg',
    filename: 'ride.jpg',
    bytes: 1000,
    width: 1200,
    height: 800,
    durationMs: null,
    alt: '',
    publicUrl: 'https://runsheet.test/m/ride.jpg',
    async read(offset, length) {
      reads.push([offset, length])
      return new ArrayBuffer(length)
    },
    async stream() {
      throw new Error('The X adapter reads in parts.')
    },
    ...over,
  }
  return { media, reads }
}

export const fakeVideo = (bytes: number, over: Partial<PublishMedia> = {}) =>
  fakeMedia({ kind: 'video', mime: 'video/mp4', filename: 'tour.mp4', durationMs: 60_000, bytes, ...over })

export const env = { X_CLIENT_ID: 'client', X_CLIENT_SECRET: 'secret' } as Env

export function fakeJob(over: Partial<PublishJob<XCredentials>> = {}) {
  const saved: Record<string, unknown>[] = []
  const job: PublishJob<XCredentials> = {
    env,
    fetch: (async () => {
      throw new Error('No fetch given.')
    }) as Fetcher,
    channel: { id: 'c1', externalId: '42', handle: '@northlane' },
    credentials: { accessToken: 'access-1', refreshToken: 'refresh-1' },
    text: 'Sunday ride at nine',
    media: [],
    options: {},
    state: null,
    async saveState(state) {
      saved.push(structuredClone(state))
    },
    ...over,
  }
  return { job, saved }
}
