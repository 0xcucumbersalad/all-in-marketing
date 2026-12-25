import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PlatformId } from '../src/shared/platforms'
import { schema } from '../src/worker/db'
import { type AppEnv, errorResponse } from '../src/worker/lib/http'
import { getAdapter } from '../src/worker/platforms'
import type { Fetcher } from '../src/worker/platforms/types'
import { consumePublishBatch } from '../src/worker/publish/consumer'
import { runScheduled } from '../src/worker/publish/scheduled'
import { channelRoutes } from '../src/worker/routes/channels'
import { postRoutes } from '../src/worker/routes/posts'
import { addChannel, addPost } from './support/data'
import { createBatch, createTestEnv, type TestEnv } from './support/env'

// The whole engine with the real adapters, against platforms that misbehave.

const NOW = Date.UTC(2027, 0, 5, 9)
const MINUTE = 60_000
const CREDENTIALS = {
  x: { accessToken: 'a', refreshToken: 'r' },
  bluesky: { did: 'did:plc:a', service: 'https://bsky.social', pds: 'https://pds.example.com', accessJwt: 'a', refreshJwt: 'r' },
  facebook: { pageToken: 'p' },
  instagram: { pageToken: 'p' },
  threads: { accessToken: 'a' },
} satisfies Record<PlatformId, object>

let t: TestEnv
let app: Hono<AppEnv>
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  for (const level of ['info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
  t = createTestEnv()
  Object.assign(t.env, { META_APP_ID: 'a', META_APP_SECRET: 's', X_CLIENT_ID: 'c', X_CLIENT_SECRET: 's' })
  app = new Hono<AppEnv>()
  app.onError((error, c) => errorResponse(c, error))
  app.use(async (c, next) => {
    c.set('db', t.db)
    await next()
  })
  app.route('/', postRoutes)
  app.route('/', channelRoutes)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const request = (method: string, path: string, body?: unknown) =>
  app.request(path, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }, t.env)
const target = async (id: string) => (await t.db.select().from(schema.postTargets).where(eq(schema.postTargets.id, id)))[0]!
const post = async (id: string) => (await t.db.select().from(schema.posts).where(eq(schema.posts.id, id)))[0]!
const connect = (platform: PlatformId, extra: object = {}) => addChannel(t.env, t.db, { platform, externalId: '111', credentials: CREDENTIALS[platform], ...extra })

type Answer = (path: string, method: string, url: URL) => Response | undefined
/** Answers like a platform on which everything works, apart from what `answer` decides. */
const platform = (answer: Answer): Fetcher =>
  (async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input))
    const path = url.pathname
    const special = answer(path, init.method ?? 'GET', url)
    if (special) return special
    if (path.endsWith('getRecord')) return Response.json({ error: 'RecordNotFound' }, { status: 400 })
    if (path.endsWith('threads_publishing_limit')) return Response.json({ data: [] })
    if (path.endsWith('/c1')) return Response.json({ status: 'FINISHED', status_code: 'FINISHED' })
    return Response.json({ id: path.endsWith('/threads') || path.endsWith('/media') ? 'c1' : '111_9', data: { id: '9' } })
  }) as Fetcher

/** Publishes one post, and carries on with every retry and check until the queue is empty. */
async function publish(channelId: string, fetch: Fetcher, media?: 'image' | 'video') {
  const { postId, targetIds } = await addPost(t.db, [channelId], { status: 'scheduled', scheduledAt: NOW })
  if (media) {
    const mime = media === 'video' ? 'video/mp4' : 'image/jpeg'
    await t.db.insert(schema.media).values({ id: 'm1', key: 'm1', kind: media, mime, filename: 'f', bytes: 5, width: 1080, height: 1080, durationMs: media === 'video' ? 10_000 : null, ready: true, createdAt: 1 })
    await t.db.insert(schema.postMedia).values({ postId, mediaId: 'm1', position: 0 })
    t.bucket.objects.set('m1', new Uint8Array(5))
  }
  const deps = { fetch, adapterFor: getAdapter }
  await runScheduled(t.env, NOW, deps)
  for (let next = t.queue.messages.shift(); next; next = t.queue.messages.shift()) {
    vi.setSystemTime(Date.now() + next.delaySeconds * 1_000)
    await consumePublishBatch(createBatch([next.body.targetId]).batch, t.env, deps)
  }
  return target(targetIds[0]!)
}

describe('two devices changing one post at the same moment', () => {
  const HOUR = 60 * MINUTE
  it.each([
    ['put on the schedule', 'draft', 'schedule', { scheduledAt: NOW + HOUR }],
    ['published', 'draft', 'publish', undefined],
    ['taken off the schedule', 'scheduled', 'unschedule', undefined],
    ['moved', 'scheduled', 'schedule', { scheduledAt: NOW + 2 * HOUR }],
  ] as const)('saving a text cannot undo that the post was %s', async (_, start, action, body) => {
    const account = await connect('x')
    // From the action well ahead of the save to the save well ahead of the action.
    for (let head = -12; head <= 12; head++) {
      const { postId, targetIds } = await addPost(t.db, [account.id], { status: start, scheduledAt: start === 'scheduled' ? NOW + HOUR : null })
      const save = { body: 'Edited', mediaIds: [], targets: [{ channelId: account.id, bodyOverride: null, options: {} }], baseUpdatedAt: (await post(postId)).updatedAt }
      const startAfter = async (turns: number, run: () => Response | Promise<Response>) => {
        for (let turn = 0; turn < turns; turn++) await new Promise((resolve) => setImmediate(resolve))
        return run()
      }
      const [saved, acted] = await Promise.all([
        startAfter(-head, () => request('PUT', `/posts/${postId}`, save)),
        startAfter(head, () => request('POST', `/posts/${postId}/${action}`, body)),
      ])

      const [after, booked] = [await post(postId), await target(targetIds[0]!)]
      // Whoever came second was told so, and post and target always agree.
      expect([200, 409]).toContain(saved.status)
      expect([200, 409]).toContain(acted.status)
      if (acted.status === 200 && action === 'schedule') expect([after.status, booked.status, booked.nextRunAt]).toEqual(['scheduled', 'scheduled', body!.scheduledAt])
      if (acted.status === 200 && action === 'publish') expect([after.status, booked.status]).toEqual(['publishing', 'queued'])
      if (acted.status === 200 && action === 'unschedule') expect([after.status, booked.status, booked.nextRunAt]).toEqual(['draft', 'draft', null])
      if (acted.status === 409) expect([after.status, booked.status, after.body]).toEqual([start, start, 'Edited'])
    }
  })
})

describe('a Facebook video', () => {
  const video = (statusOf: (poll: number) => Response) => {
    let polls = 0
    return platform((_, method, url) => (method === 'GET' && url.searchParams.get('fields') === 'status' ? statusOf(++polls) : undefined))
  }
  const phase = (video_status: string) => Response.json({ status: { video_status } })

  it('is published once Facebook says it is ready', async () => {
    const account = await connect('facebook')
    expect((await publish(account.id, video((poll) => phase(poll < 3 ? 'processing' : 'ready')), 'video')).status).toBe('published')
  })

  it('is not called published because one look at it failed', async () => {
    const account = await connect('facebook')
    expect(await publish(account.id, video((poll) => (poll === 1 ? new Response('', { status: 503 }) : phase('error'))), 'video')).toMatchObject({ status: 'failed', errorCode: 'media' })
  })

  it.each(['processing', 'upload_complete'])('asks a person when it stays at "%s"', async (stuck) => {
    const account = await connect('facebook')
    expect(await publish(account.id, video(() => phase(stuck)), 'video')).toMatchObject({ status: 'unknown', errorCode: 'connection_lost' })
  })
})

it.each([
  ['x', /\/2\/tweets$/],
  ['bluesky', /createRecord$/],
  ['facebook', /\/feed$/],
  ['threads', /threads_publish$/],
] as const)('%s: a request that ran out of time is not a refusal', async (name, publicRequest) => {
  const account = await connect(name)
  const sent = await publish(account.id, platform((path) => (publicRequest.test(path) ? new Response('Request Timeout', { status: 408 }) : undefined)))
  expect(sent.status).toBe('unknown')
})

it('Threads: a refused second call does not settle what became of the first', async () => {
  const account = await connect('threads')
  let calls = 0
  const { status, errorMessage } = await publish(
    account.id,
    platform((path) => {
      if (!path.endsWith('threads_publish')) return undefined
      // The first answer is lost to a crash, which leaves only the saved state behind.
      return ++calls === 1 ? Response.json({ error: { code: 100, message: 'Invalid parameter' } }, { status: 400 }) : undefined
    }),
  )
  expect(status).toBe('failed')

  const { targetIds } = await addPost(t.db, [account.id], { status: 'queued' })
  await t.db.update(schema.postTargets).set({ state: { container: 'c1', sent: true } }).where(eq(schema.postTargets.id, targetIds[0]!))
  calls = 0
  const fetch = platform((path) => (path.endsWith('threads_publish') ? Response.json({ error: { code: 100, message: 'Invalid parameter' } }, { status: 400 }) : undefined))
  await consumePublishBatch(createBatch([targetIds[0]!]).batch, t.env, { fetch, adapterFor: getAdapter })
  expect((await target(targetIds[0]!)).status).toBe('unknown')
  expect(errorMessage).toBeTruthy()
})

describe('a job that died', () => {
  const states: [PlatformId, before: object, after: object][] = [
    ['x', { uploads: [{ id: '1', sent: 5, step: 'processing' }] }, { creating: true }],
    ['bluesky', { video: { jobId: 'j', file: 'f' } }, { rkey: '3kabc' }],
    ['facebook', { photos: { a: { id: '1', at: NOW } } }, { videoId: '9' }],
    ['instagram', { items: [{ id: 'c1', ready: false }] }, { calledAt: NOW }],
    ['threads', { container: 'c1' }, { container: 'c1', sent: true }],
  ]
  it.each(states)('on %s goes again when it had only prepared the media, and is checked by a person when it was sending', async (name, before, after) => {
    const account = await connect(name)
    const rows = await Promise.all([before, after].map(() => addPost(t.db, [account.id], { status: 'publishing' })))
    for (const [i, state] of [before, after].entries()) {
      await t.db.update(schema.postTargets).set({ state: state as Record<string, unknown>, claimedAt: NOW - 30 * MINUTE, attempts: 1 }).where(eq(schema.postTargets.id, rows[i]!.targetIds[0]!))
    }
    await runScheduled(t.env, NOW, { fetch: platform(() => undefined), adapterFor: getAdapter })
    expect((await target(rows[0]!.targetIds[0]!)).status).toBe('queued')
    expect((await target(rows[1]!.targetIds[0]!)).status).toBe('unknown')
  })
})

it('X limiting how often sign-ins are renewed does not disconnect the account', async () => {
  const account = await connect('x', { tokenExpiresAt: NOW + 20 * MINUTE })
  const sent = await publish(account.id, platform((path) => (path.endsWith('/oauth2/token') ? new Response('Too Many Requests', { status: 429, headers: { 'retry-after': '60' } }) : undefined)))
  const [channel] = await t.db.select().from(schema.channels).where(eq(schema.channels.id, account.id))
  expect([channel!.status, sent.status]).toEqual(['active', 'published'])
})

it('an account keeps a post that may be live, even when disconnecting is forced', async () => {
  const account = await connect('bluesky')
  const { targetIds } = await addPost(t.db, [account.id], { status: 'scheduled', scheduledAt: NOW })
  const deps = { fetch: platform((path) => (path.endsWith('createRecord') ? new Response('', { status: 503 }) : undefined)), adapterFor: getAdapter }
  await runScheduled(t.env, NOW, deps)
  await consumePublishBatch(createBatch([targetIds[0]!]).batch, t.env, deps)
  expect(await target(targetIds[0]!)).toMatchObject({ status: 'queued', errorCode: 'connection_lost' })
  expect((await request('DELETE', `/channels/${account.id}?force=1`)).status).toBe(409)
  expect(await target(targetIds[0]!)).toMatchObject({ status: 'queued' })
})
