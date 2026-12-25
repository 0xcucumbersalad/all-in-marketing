import { describe, expect, it, vi } from 'vitest'
import type { TargetOptions } from '../src/shared/contract'
import { threadsProvider } from '../src/worker/connect/threads'
import { PlatformError } from '../src/worker/platforms/errors'
import { threads } from '../src/worker/platforms/threads'
import type { ThreadsCredentials } from '../src/worker/platforms/threads-api'
import type { Fetcher, PublishJob, PublishMedia, PublishResult } from '../src/worker/platforms/types'

const TOKEN = 'THAAtoken0123456789012345678901'
const env = {
  PUBLIC_URL: 'https://posts.example.com',
  THREADS_APP_ID: '990602627938098',
  THREADS_APP_SECRET: 'app-secret',
} as Env

interface Call {
  method: string
  path: string
  query: URLSearchParams
  body: Record<string, string>
  authorization: string | null
}
type Answer = { status?: number; json?: unknown; text?: string } | Error
type Handler = (call: Call) => Answer

const ok = (json: unknown): Answer => ({ json })
const refused = (error: Record<string, unknown>, status = 400): Answer => ({ status, json: { error } })

/** A fake Threads. Each test says how it answers; every request is kept. */
function fakeThreads(handler: Handler) {
  const calls: Call[] = []
  const fetcher = (async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(input)
    const body = init.body instanceof FormData || init.body instanceof URLSearchParams ? init.body : new URLSearchParams()
    const call: Call = {
      method: init.method ?? 'GET',
      path: url.pathname,
      query: url.searchParams,
      body: Object.fromEntries([...body.entries()].map(([key, value]) => [key, String(value)])),
      authorization: new Headers(init.headers).get('authorization'),
    }
    calls.push(call)
    const answer = handler(call)
    if (answer instanceof Error) throw answer
    return new Response(answer.text ?? JSON.stringify(answer.json), { status: answer.status ?? 200 })
  }) as Fetcher
  const sent = (suffix: string, method = 'POST') => calls.filter((call) => call.method === method && call.path.endsWith(suffix))
  return { fetcher, calls, sent }
}

/** Answers every step of a healthy account. `overrides` run first and may pass by returning undefined. */
function healthy(overrides: (call: Call) => Answer | undefined = () => undefined): Handler {
  let created = 0
  return (call) => {
    const answer = overrides(call)
    if (answer) return answer
    if (call.path.endsWith('/threads_publishing_limit')) return ok({ data: [{ quota_usage: 3, config: { quota_total: 250, quota_duration: 86400 } }] })
    if (call.path.endsWith('/threads')) return ok({ id: `container-${++created}` })
    if (call.path.endsWith('/threads_publish')) return ok({ id: 'post-1' })
    if (call.query.get('fields') === 'permalink') return ok({ permalink: 'https://www.threads.com/@shop/post/abc' })
    return ok({ status: 'FINISHED', id: call.path.split('/').at(-1) })
  }
}

const status = (value: string, error_message?: string) => (call: Call) =>
  call.query.get('fields')?.startsWith('status') ? ok({ status: value, error_message }) : undefined

const image = (over: Partial<PublishMedia> = {}): PublishMedia => ({
  kind: 'image',
  mime: 'image/jpeg',
  filename: 'shop.jpg',
  bytes: 1000,
  width: 1080,
  height: 1080,
  durationMs: null,
  alt: '',
  publicUrl: 'https://posts.example.com/m/shop.jpg',
  read: () => Promise.reject(new Error('Threads downloads media itself')),
  stream: () => Promise.reject(new Error('Threads downloads media itself')),
  ...over,
})
const video = (over: Partial<PublishMedia> = {}) =>
  image({ kind: 'video', mime: 'video/mp4', filename: 'ride.mp4', publicUrl: 'https://posts.example.com/m/ride.mp4', ...over })

interface Draft {
  text?: string
  media?: PublishMedia[]
  options?: TargetOptions
  state?: Record<string, unknown> | null
  env?: Env
}

function run(handler: Handler, { text = 'Open Sunday', media = [], options = {}, state = null, env: jobEnv = env }: Draft = {}) {
  const api = fakeThreads(handler)
  const saved: Record<string, unknown>[] = []
  const job: PublishJob<ThreadsCredentials> = {
    env: jobEnv,
    fetch: api.fetcher,
    channel: { id: 'channel', externalId: '17841405793187218', handle: 'shop' },
    credentials: { accessToken: TOKEN },
    text,
    media,
    options,
    state,
    saveState: async (next) => void saved.push(structuredClone(next)),
  }
  return { ...api, saved, job, result: threads.publish(job) }
}

const failure = (result: Promise<PublishResult>) =>
  result.then(
    () => expect.unreachable('should have failed'),
    (error: unknown) => {
      expect(error).toBeInstanceOf(PlatformError)
      return error as PlatformError
    },
  )

describe('text posts', () => {
  it('creates, checks, publishes and returns the permalink', async () => {
    const { result, calls, sent } = run(healthy(), { text: 'Book at https://example.com/tune-up.', options: { threadsReplyControl: 'mentioned_only' } })
    expect(await result).toEqual({ kind: 'published', externalId: 'post-1', url: 'https://www.threads.com/@shop/post/abc' })
    expect(sent('/threads')[0]).toMatchObject({
      path: '/v1.0/17841405793187218/threads',
      body: {
        media_type: 'TEXT',
        text: 'Book at https://example.com/tune-up.',
        link_attachment: 'https://example.com/tune-up',
        reply_control: 'mentioned_only',
      },
    })
    expect(sent('/threads_publish').map((call) => call.body)).toEqual([{ creation_id: 'container-1' }])
    expect(calls.every((call) => call.authorization === `Bearer ${TOKEN}` && !call.query.has('access_token'))).toBe(true)
  })

  it('leaves the link attachment out when there is no link', async () => {
    const { result, sent } = run(healthy())
    await result
    expect(sent('/threads')[0]?.body).toEqual({ media_type: 'TEXT', text: 'Open Sunday' })
  })

  it('records that it is about to publish before it does', async () => {
    const { saved, result, job } = run(healthy((call) => (call.path.endsWith('/threads_publish') ? new Error('worker died') : undefined)))
    await failure(result)
    expect(saved.at(-1)).toMatchObject({ container: 'container-1', sent: true })
    const stopped = vi.fn(() => Promise.reject(new Error('database is down')))
    const api = fakeThreads(healthy())
    await expect(threads.publish({ ...job, fetch: api.fetcher, saveState: stopped })).rejects.toThrow('database is down')
    expect(api.sent('/threads_publish')).toHaveLength(0)
  })

  it('works from localhost', async () => {
    const { result } = run(healthy(), { env: { ...env, PUBLIC_URL: 'http://localhost:5180' } as Env })
    expect(await result).toMatchObject({ kind: 'published' })
  })

  it('still counts as published when the permalink cannot be read', async () => {
    const { result } = run(healthy((call) => (call.query.get('fields') === 'permalink' ? { status: 500, text: '' } : undefined)))
    expect(await result).toEqual({ kind: 'published', externalId: 'post-1', url: null })
  })
})

describe('media posts', () => {
  it.each(['http://localhost:5180', 'https://localhost:5180', 'http://posts.example.com', 'https://127.0.0.1'])('fails before calling Threads from %s', async (url) => {
    const { result, calls } = run(healthy(), { media: [image()], env: { ...env, PUBLIC_URL: url } as Env })
    expect(await failure(result)).toMatchObject({ code: 'media', retryable: false, message: expect.stringContaining('deployed app') })
    expect(calls).toHaveLength(0)
  })

  it('sends an image with alt text, waits, then publishes the same container', async () => {
    const draft: Draft = { text: 'See https://example.com', media: [image({ alt: 'x'.repeat(1200) })], options: { threadsReplyControl: 'everyone' } }
    const first = run(healthy(), draft)
    const pending = await first.result
    expect(pending).toMatchObject({ kind: 'pending', retryInSeconds: 30 })
    expect(first.sent('/threads')[0]?.body).toEqual({
      media_type: 'IMAGE',
      image_url: 'https://posts.example.com/m/shop.jpg',
      alt_text: 'x'.repeat(1000),
      text: 'See https://example.com',
      reply_control: 'everyone',
    })
    expect(first.sent('/threads_publish')).toHaveLength(0)

    if (pending.kind !== 'pending') return
    const second = run(healthy(), { ...draft, state: pending.state })
    expect(await second.result).toMatchObject({ kind: 'published' })
    expect(second.sent('/threads')).toHaveLength(0)
    expect(second.sent('/threads_publish')[0]?.body).toEqual({ creation_id: 'container-1' })
  })

  it('sends a video', async () => {
    const { result, sent } = run(healthy(), { text: '', media: [video()] })
    await result
    expect(sent('/threads')[0]?.body).toEqual({ media_type: 'VIDEO', video_url: 'https://posts.example.com/m/ride.mp4' })
  })

  it('builds a carousel in order, once its items are ready', async () => {
    const media = [image({ alt: 'The shop' }), video()]
    const first = run(healthy(), { media })
    const pending = await first.result
    expect(first.sent('/threads').map((call) => call.body)).toEqual([
      { media_type: 'IMAGE', image_url: 'https://posts.example.com/m/shop.jpg', alt_text: 'The shop', is_carousel_item: 'true' },
      { media_type: 'VIDEO', video_url: 'https://posts.example.com/m/ride.mp4', is_carousel_item: 'true' },
    ])
    if (pending.kind !== 'pending') return expect.unreachable()

    const busy = run(healthy(status('IN_PROGRESS')), { media, state: pending.state })
    expect(await busy.result).toMatchObject({ kind: 'pending', retryInSeconds: 60 })
    expect(busy.sent('/threads')).toHaveLength(0)

    const last = run(healthy(), { media, state: pending.state })
    expect(await last.result).toMatchObject({ kind: 'published' })
    expect(last.sent('/threads').map((call) => call.body)).toEqual([{ media_type: 'CAROUSEL', children: 'container-1,container-2', text: 'Open Sunday' }])
  })

  it('creates only the missing items after a restart', async () => {
    const media = [image(), image(), image()]
    const crashed = run(healthy((call) => (call.body.image_url && crashed.sent('/threads').length === 3 ? new Error('gone') : undefined)), { media })
    expect(await failure(crashed.result)).toMatchObject({ retryable: true })
    const resumed = run(healthy(), { media, state: crashed.saved.at(-1) })
    expect(await resumed.result).toMatchObject({ kind: 'pending', state: { items: ['container-1', 'container-2', 'container-1'] } })
    expect(resumed.sent('/threads')).toHaveLength(1)
  })

  it.each([
    ['INVALID_DURATION', /ride\.mp4.*5 minutes/, false],
    ['FAILED_DOWNLOADING_VIDEO', /ride\.mp4.*downloaded/, true],
    ['UNKNOWN', /ride\.mp4/, false],
  ])('explains %s', async (reason, message, retryable) => {
    const { result } = run(healthy(status('ERROR', reason)), { media: [video()], state: { container: 'c1', checks: 1 } })
    expect(await failure(result)).toMatchObject({ code: 'media', retryable, delivered: 'no', message: expect.stringMatching(message) })
  })

  it.each([
    ['one video', [video()], { container: 'c1', checks: 1 }, 1],
    ['a carousel', [image(), video()], { items: ['c1', 'c2'], checks: 1 }, 2],
  ])('builds new containers for %s when an automatic retry follows a failed download', async (_, media, state, created) => {
    const first = run(healthy(status('ERROR', 'FAILED_DOWNLOADING_VIDEO')), { media, state })
    expect(await failure(first.result)).toMatchObject({ retryable: true })
    const retry = run(healthy(), { media, state: first.saved.at(-1) })
    expect(await retry.result).toMatchObject({ kind: 'pending' })
    expect(retry.sent('/threads')).toHaveLength(created)
  })

  it('keeps waiting when a check fails for a passing reason, and gives up in the end', async () => {
    const down = healthy((call) => (call.query.get('fields')?.startsWith('status') ? { status: 503, text: '' } : undefined))
    expect(await run(down, { media: [video()], state: { container: 'c1', checks: 3 } }).result).toMatchObject({ kind: 'pending', state: { checks: 4 } })
    const error = await failure(run(down, { media: [video()], state: { container: 'c1', checks: 20 } }).result)
    expect(error).toMatchObject({ code: 'media', delivered: 'no' })
  })
})

describe('never posting twice', () => {
  const state = { container: 'c1', sent: true, checks: 1 }
  /** Loses the answer to every publish request, after which Threads reports `after`. */
  const losesAnswer = (after: string) => {
    let asked = false
    return healthy((call) => {
      if (!call.path.endsWith('/threads_publish')) return asked ? status(after)(call) : undefined
      asked = true
      return new Error('reset')
    })
  }

  it('asks what became of the container before anything else', async () => {
    const { result, calls } = run(healthy(status('PUBLISHED')), { state })
    expect(await result).toMatchObject({ kind: 'published', externalId: 'post-1' })
    expect(calls[0]).toMatchObject({ method: 'GET', path: '/v1.0/c1' })
    expect(calls.some((call) => call.path.endsWith('/threads'))).toBe(false)
  })

  it('publishes the same container when Threads says it never went out', async () => {
    const { result, sent } = run(healthy(), { state })
    expect(await result).toMatchObject({ kind: 'published' })
    expect(sent('/threads')).toHaveLength(0)
    expect(sent('/threads_publish').map((call) => call.body.creation_id)).toEqual(['c1'])
  })

  it('waits without sending while Threads is still publishing', async () => {
    const { result, sent } = run(healthy(status('IN_PROGRESS')), { state })
    expect(await result).toMatchObject({ kind: 'pending', state: { container: 'c1', sent: true, checks: 2 } })
    expect(sent('/threads_publish')).toHaveLength(0)
  })

  it('leaves it to a person when Threads never says', async () => {
    const { result } = run(healthy(status('IN_PROGRESS')), { state: { ...state, checks: 20 } })
    expect(await failure(result)).toMatchObject({ delivered: 'maybe' })
  })

  it('leaves it to a person when the account was signed out in between', async () => {
    const { result } = run(healthy((call) => (call.query.has('fields') ? refused({ code: 190, message: 'expired' }) : undefined)), { state })
    expect(await failure(result)).toMatchObject({ code: 'auth', delivered: 'maybe' })
  })

  it('finds the post when only the answer was lost', async () => {
    let attempts = 0
    const { result, sent } = run(
      healthy((call) => {
        if (call.path.endsWith('/threads_publish')) return ++attempts === 1 ? new Error('reset') : undefined
        return attempts > 0 ? status('PUBLISHED')(call) : undefined
      }),
    )
    expect(await result).toMatchObject({ kind: 'published', externalId: 'post-1' })
    expect(sent('/threads')).toHaveLength(1)
  })

  it.each(['FINISHED', 'IN_PROGRESS', 'ERROR'])('does not send again after a lost answer when the container is %s', async (after) => {
    const { result, sent } = run(losesAnswer(after))
    expect(await failure(result)).toMatchObject({ code: 'connection_lost', delivered: 'maybe', retryable: false })
    expect(sent('/threads_publish')).toHaveLength(1)
  })

  it('asks again later when the post is live but its id cannot be read', async () => {
    const { result } = run(losesAnswer('PUBLISHED'), { state })
    // The first check says FINISHED, so it sends once, loses the answer, and then learns the post is live.
    expect(await failure(result)).toMatchObject({ delivered: 'maybe' })
    const later = run(healthy((call) => (call.path.endsWith('/threads_publish') ? new Error('reset') : status('PUBLISHED')(call))), { state })
    expect(await later.result).toMatchObject({ kind: 'pending', state: { container: 'c1', sent: true } })
  })

  it.each([
    ['a server error', { status: 502, text: 'bad gateway' }],
    ['an unreadable answer', { text: '<html>' }],
    ['a passing Graph error', refused({ code: 2, message: 'Service temporarily unavailable' })],
  ])('treats %s to the publish request as maybe live', async (_, answer) => {
    const { result } = run(healthy((call) => (call.path.endsWith('/threads_publish') ? answer : undefined)))
    expect(await failure(result)).toMatchObject({ delivered: 'maybe', retryable: false })
  })

  it('says it was not sent when the container expired', async () => {
    const { result } = run(healthy(status('EXPIRED')), { state })
    expect(await failure(result)).toMatchObject({ delivered: 'no', retryable: false, message: expect.stringContaining('24 hours') })
  })
})

describe('errors', () => {
  const onCreate = (answer: Answer) => run(healthy((call) => (call.path.endsWith('/threads') ? answer : undefined))).result

  it.each([
    ['an expired token', refused({ code: 190, message: `Malformed access token ${TOKEN}` }, 401), { code: 'auth', retryable: false }],
    ['a missing permission', refused({ code: 10, message: 'Application does not have permission' }, 403), { code: 'auth', retryable: false }],
    ['too many calls', refused({ code: 4, message: 'Application request limit reached' }), { code: 'rate_limited', retryable: true }],
    ['HTTP 429', { status: 429, json: {} }, { code: 'rate_limited', retryable: true }],
    ['a passing fault', refused({ code: 2, message: 'Service temporarily unavailable' }), { code: 'unavailable', retryable: true }],
    ['a file it cannot fetch', refused({ code: 9004, message: 'The media could not be fetched' }), { code: 'media', retryable: false }],
    ['anything else', refused({ code: 100, message: 'Invalid parameter', error_user_msg: 'The text is too long' }), { code: 'rejected', retryable: false, message: expect.stringContaining('The text is too long.') }],
    ['too many links', refused({ code: 1, message: 'THREADS_API__LINK_LIMIT_EXCEEDED' }), { code: 'rejected', message: expect.stringContaining('5 different links') }],
  ])('maps %s', async (_, answer, expected) => {
    const error = await failure(onCreate(answer))
    expect(error).toMatchObject({ delivered: 'no', ...expected })
    expect(error.message).not.toContain(TOKEN)
  })

  it('never repeats a token that Meta quotes back', async () => {
    const error = await failure(onCreate(refused({ code: 100, message: `Cannot parse ${TOKEN}` })))
    expect(error.message).toContain('[token]')
  })

  it('stops at the daily limit before creating anything', async () => {
    const { result, sent } = run(healthy((call) => (call.path.endsWith('limit') ? ok({ data: [{ quota_usage: 250, config: { quota_total: 250 } }] }) : undefined)))
    expect(await failure(result)).toMatchObject({ code: 'rate_limited', retryable: true, message: expect.stringContaining('250 posts') })
    expect(sent('/threads')).toHaveLength(0)
  })

  it.each([
    ['HTTP 429', { status: 429, json: {} }, 'rate_limited'],
    ['a refusal', refused({ code: 100, message: 'Invalid parameter' }), 'rejected'],
  ])('forgets that it was publishing after %s, and keeps the container', async (_, answer, code) => {
    const first = run(healthy((call) => (call.path.endsWith('/threads_publish') ? answer : undefined)))
    expect(await failure(first.result)).toMatchObject({ code, delivered: 'no' })
    expect(first.saved.map((state) => state.sent)).toEqual([true, false])

    const retry = run(healthy(), { state: first.saved.at(-1) })
    expect(await retry.result).toMatchObject({ kind: 'published' })
    expect(retry.sent('/threads')).toHaveLength(0)
    expect(retry.sent('/threads_publish')[0]?.body).toEqual({ creation_id: 'container-1' })
  })

  it('still remembers that it was publishing when the answer was lost', async () => {
    const { result, saved } = run(healthy((call) => (call.path.endsWith('/threads_publish') ? new Error('reset') : undefined)))
    await failure(result)
    expect(saved.at(-1)).toMatchObject({ sent: true })
  })
})

describe('signing in', () => {
  const redirectUri = 'https://posts.example.com/api/connect/threads/callback'
  const exchange = (handler: Handler) => {
    const api = fakeThreads(handler)
    return { ...api, accounts: threadsProvider.exchange({ env, fetch: api.fetcher, code: 'AQBx-hBsH3#_', codeVerifier: 'unused', redirectUri }) }
  }

  it('asks for permission to read the profile and to post', () => {
    const url = new URL(threadsProvider.authorizeUrl({ env, state: 'abc', codeChallenge: 'unused', redirectUri }))
    expect(url.origin + url.pathname).toBe('https://threads.com/oauth/authorize')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: '990602627938098',
      redirect_uri: redirectUri,
      scope: 'threads_basic,threads_content_publish',
      response_type: 'code',
      state: 'abc',
    })
  })

  it('trades the code for a 60-day token and reads the profile', async () => {
    const before = Date.now()
    const { accounts, calls } = exchange(({ path }) => {
      // As text, because the real id does not survive JSON.parse.
      if (path === '/oauth/access_token') return { text: '{"access_token":"short","token_type":"bearer","user_id":17841405793187218123}' }
      if (path === '/access_token') return ok({ access_token: 'long', token_type: 'bearer', expires_in: 5_183_944 })
      return ok({ id: '17841405793187218123', username: 'shop', name: 'The Shop', threads_profile_picture_url: 'https://cdn.example/p.jpg' })
    })
    const [account] = await accounts
    expect(account).toMatchObject({
      kind: 'channel',
      platform: 'threads',
      externalId: '17841405793187218123',
      handle: 'shop',
      displayName: 'The Shop',
      avatarUrl: 'https://cdn.example/p.jpg',
      credentials: { accessToken: 'long' },
    })
    expect(account!.tokenExpiresAt).toBeGreaterThanOrEqual(before + 5_183_944_000)
    expect(calls[0]).toMatchObject({
      method: 'POST',
      body: { client_id: '990602627938098', client_secret: 'app-secret', grant_type: 'authorization_code', redirect_uri: redirectUri, code: 'AQBx-hBsH3' },
    })
    expect(Object.fromEntries(calls[1]!.query)).toEqual({ grant_type: 'th_exchange_token', client_secret: 'app-secret', access_token: 'short' })
    expect(calls[2]).toMatchObject({ path: '/v1.0/me', authorization: 'Bearer long' })
  })

  it('says to start again when the code was used before', async () => {
    const { accounts } = exchange(() => ({
      status: 400,
      json: { error_type: 'OAuthException', code: 400, error_message: 'Matching code was not found or was already used' },
    }))
    await expect(accounts).rejects.toMatchObject({ code: 'auth', message: expect.stringContaining('Start again from Accounts.') })
  })
})

describe('refreshing', () => {
  const refresh = (handler: Handler) => {
    const api = fakeThreads(handler)
    return { ...api, result: threads.refresh!({ env, fetch: api.fetcher, credentials: { accessToken: TOKEN } }) }
  }

  it('starts well before the token expires but never in its first day', () => {
    expect(threads.refreshWithinMs).toBeGreaterThan(7 * 86_400_000)
    expect(threads.refreshWithinMs).toBeLessThan(59 * 86_400_000)
  })

  it('swaps the token for a new one', async () => {
    const { result, calls } = refresh(() => ok({ access_token: 'newer', token_type: 'bearer', expires_in: 5_183_944 }))
    expect(await result).toMatchObject({ credentials: { accessToken: 'newer' }, tokenExpiresAt: expect.any(Number) })
    expect(calls[0]).toMatchObject({ method: 'GET', path: '/refresh_access_token' })
    expect(Object.fromEntries(calls[0]!.query)).toEqual({ grant_type: 'th_refresh_token', access_token: TOKEN })
  })

  it('tells a dead token from a passing fault', async () => {
    await expect(refresh(() => refused({ code: 190, message: 'Session has expired' })).result).rejects.toMatchObject({ code: 'auth', retryable: false })
    await expect(refresh(() => ({ status: 500, text: '' })).result).rejects.toMatchObject({ code: 'unavailable', retryable: true })
  })
})
