import { Hono } from 'hono'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Post, SavePostInput } from '../src/shared/contract'
import { type AppEnv, errorResponse } from '../src/worker/lib/http'
import { postRoutes } from '../src/worker/routes/posts'
import { addChannel } from './support/data'
import { createTestEnv, type TestEnv } from './support/env'

let t: TestEnv
let app: Hono<AppEnv>
let x: string
let threads: string
const TOMORROW = Date.now() + 86_400_000

beforeEach(async () => {
  t = createTestEnv()
  app = new Hono<AppEnv>()
  app.onError((error, c) => errorResponse(c, error))
  app.use(async (c, next) => {
    c.set('db', t.db)
    await next()
  })
  app.route('/', postRoutes)
  x = (await addChannel(t.env, t.db, { platform: 'x' })).id
  threads = (await addChannel(t.env, t.db, { platform: 'threads' })).id
})

async function send<T = Post>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
  const response = await app.request(path, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }, t.env)
  return { status: response.status, body: (response.status === 204 ? null : await response.json()) as T }
}

const draft = (body: string, ...channelIds: string[]): SavePostInput => ({
  body,
  mediaIds: [],
  targets: channelIds.map((channelId) => ({ channelId, bodyOverride: null, options: {} })),
})

async function scheduled(body = 'Hello', ...channelIds: string[]): Promise<Post> {
  const { body: post } = await send('POST', '/posts', draft(body, ...(channelIds.length ? channelIds : [x, threads])))
  return (await send('POST', `/posts/${post.id}/schedule`, { scheduledAt: TOMORROW })).body
}

const targets = (postId: string) =>
  t.d1.rows<{ channel_id: string; status: string; next_run_at: number | null }>('SELECT channel_id, status, next_run_at FROM post_targets WHERE post_id = ? ORDER BY channel_id', postId)

describe('editing a scheduled post', () => {
  it('keeps it booked, with accounts added and removed', async () => {
    const post = await scheduled('Hello', x)
    const { status, body } = await send('PUT', `/posts/${post.id}`, { ...draft('Changed', threads), baseUpdatedAt: post.updatedAt })
    expect(status).toBe(200)
    expect(body).toMatchObject({ body: 'Changed', status: 'scheduled', scheduledAt: TOMORROW })
    expect(targets(post.id)).toEqual([{ channel_id: threads, status: 'scheduled', next_run_at: TOMORROW }])
  })

  it('refuses an edit that could not be published and leaves the booked version alone', async () => {
    const post = await scheduled('Hello', x)
    const { status } = await send('PUT', `/posts/${post.id}`, draft('a'.repeat(281), x))
    expect(status).toBe(422)
    expect((await send('GET', `/posts/${post.id}`)).body).toMatchObject({ body: 'Hello', status: 'scheduled' })
  })

  it('leaves everything as it was when the database fails halfway', async () => {
    const post = await scheduled('Hello', x, threads)
    t.d1.beforeStatement = (sql) => {
      if (/insert into "events"/i.test(sql)) throw new Error('D1 went away')
    }
    expect((await send('PUT', `/posts/${post.id}`, draft('Changed', x))).status).toBe(500)
    t.d1.beforeStatement = () => {}
    expect((await send('GET', `/posts/${post.id}`)).body).toMatchObject({ body: 'Hello', status: 'scheduled' })
    expect(targets(post.id)).toHaveLength(2)
  })
})

describe('a post that has started publishing', () => {
  // The claim lands after the route has read the post and before it writes.
  const claimBeforeWrite = (postId: string) => {
    let done = false
    t.d1.beforeStatement = (sql) => {
      if (done || !/^update "posts" set "body" = NULL/i.test(sql)) return
      done = true
      t.d1.sqlite.exec(`UPDATE post_targets SET status = 'queued' WHERE post_id = '${postId}' AND channel_id = '${x}'`)
    }
  }

  it.each([
    ['edited', 'PUT', '', draft('Changed')],
    ['moved', 'POST', '/schedule', { scheduledAt: TOMORROW + 3_600_000 }],
    ['taken off the schedule', 'POST', '/unschedule', {}],
    ['published again', 'POST', '/publish', {}],
    ['deleted', 'DELETE', '', undefined],
  ])('cannot be %s', async (_, method, path, body) => {
    const post = await scheduled('Hello', x, threads)
    claimBeforeWrite(post.id)
    const input = method === 'PUT' ? draft('Changed', x, threads) : body
    const result = await send<{ error: { code: string } }>(method, `/posts/${post.id}${path}`, input)
    expect(result).toMatchObject({ status: 409, body: { error: { code: 'already_sent' } } })
    expect((await send('GET', `/posts/${post.id}`)).body).toMatchObject({ body: 'Hello', scheduledAt: TOMORROW })
  })
})

it('refuses to save over a newer version', async () => {
  const { body: post } = await send('POST', '/posts', draft('Hello', x))
  expect((await send<{ error: { code: string } }>('PUT', `/posts/${post.id}`, { ...draft('Mine'), baseUpdatedAt: post.updatedAt - 1 })).body.error.code).toBe('stale')
})

it('hands each account to the queue once when "Publish now" is pressed twice', async () => {
  const { body: post } = await send('POST', '/posts', draft('Hello', x, threads))
  await Promise.all([send('POST', `/posts/${post.id}/publish`), send('POST', `/posts/${post.id}/publish`)])
  expect(t.queue.messages.map((m) => m.body.targetId).sort()).toEqual(post.targets.map((target) => target.id).sort())
})

it('does not schedule into the past, without accounts, or to an account that needs reconnecting', async () => {
  const { body: post } = await send('POST', '/posts', draft('Hello', x))
  expect((await send('POST', `/posts/${post.id}/schedule`, { scheduledAt: Date.now() - 120_000 })).status).toBe(422)
  const { body: lonely } = await send('POST', '/posts', draft('Hello'))
  expect((await send('POST', `/posts/${lonely.id}/schedule`, { scheduledAt: TOMORROW })).status).toBe(422)
  t.d1.sqlite.exec(`UPDATE channels SET status = 'needs_reconnect' WHERE id = '${x}'`)
  expect((await send('POST', `/posts/${post.id}/schedule`, { scheduledAt: TOMORROW })).status).toBe(422)
})
