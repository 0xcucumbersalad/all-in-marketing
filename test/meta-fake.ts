import { PlatformError } from '../src/worker/platforms/errors'
import type { PageCredentials } from '../src/worker/platforms/facebook'
import type { Fetcher, PublishJob, PublishMedia } from '../src/worker/platforms/types'

export const env = { META_APP_ID: 'app-1', META_APP_SECRET: 'app-secret', PUBLIC_URL: 'https://runsheet.example' } as Env

export interface Call {
  method: string
  /** Without the host and version. */
  path: string
  url: URL
  params: Record<string, string>
  headers: Headers
}

/** What Graph answers: a body, a full Response, or an Error for a dropped connection. */
type Answer = object | Response | Error

/** A fetch that records each call and answers through `respond`. */
export function fakeGraph(respond: (call: Call) => Answer) {
  const calls: Call[] = []
  const fetch: Fetcher = async (input, init) => {
    const url = new URL(String(input))
    const query = init?.method === 'POST' ? new URLSearchParams(init.body as URLSearchParams) : url.searchParams
    const call: Call = {
      method: init?.method ?? 'GET',
      path: url.pathname.replace(/^\/v[\d.]+\//, ''),
      url,
      params: Object.fromEntries(query),
      headers: new Headers(init?.headers),
    }
    calls.push(call)
    const answer = respond(call)
    if (answer instanceof Error) throw answer
    return answer instanceof Response ? answer : Response.json(answer)
  }
  return { fetch, calls, sent: () => calls.map((call) => `${call.method} ${call.path}`) }
}

export const graphError = (error: Record<string, unknown>, status = 400, headers: Record<string, string> = {}) =>
  Response.json({ error: { type: 'OAuthException', ...error } }, { status, headers })

export const image = (name: string, extra: Partial<PublishMedia> = {}): PublishMedia => ({
  kind: 'image',
  mime: 'image/jpeg',
  filename: `${name}.jpg`,
  bytes: 1000,
  width: 1080,
  height: 1080,
  durationMs: null,
  alt: '',
  publicUrl: `https://runsheet.example/m/${name}.jpg`,
  read: () => Promise.reject(new Error('not used')),
  stream: () => Promise.reject(new Error('not used')),
  ...extra,
})

export const video = (name: string): PublishMedia => image(name, { kind: 'video', mime: 'video/mp4', filename: `${name}.mp4`, durationMs: 10_000, publicUrl: `https://runsheet.example/m/${name}.mp4` })

/** A job plus every state it saved. `state` is always the latest. */
export function fakeJob(input: Partial<PublishJob<PageCredentials>> & Pick<PublishJob, 'fetch'>) {
  const saves: Record<string, unknown>[] = []
  const job: PublishJob<PageCredentials> = {
    env,
    channel: { id: 'channel-1', externalId: 'acct', handle: 'shop' },
    credentials: { pageToken: 'page-token' },
    text: 'Open at 9.',
    media: [],
    options: {},
    state: null,
    // Through JSON, because the database stores it that way.
    saveState: async (state) => void saves.push(JSON.parse(JSON.stringify(state))),
    ...input,
  }
  return { job, saves, last: () => saves.at(-1) ?? null }
}

export async function failure(promise: Promise<unknown>): Promise<PlatformError> {
  try {
    await promise
  } catch (error) {
    if (error instanceof PlatformError) return error
    throw error
  }
  throw new Error('Expected a PlatformError.')
}
