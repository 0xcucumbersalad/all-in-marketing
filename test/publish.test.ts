import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { schema } from '../src/worker/db'
import { type AppEnv, errorResponse } from '../src/worker/lib/http'
import { PlatformError } from '../src/worker/platforms/errors'
import type { PlatformAdapter, PublishJob, PublishResult } from '../src/worker/platforms/types'
import { consumePublishBatch } from '../src/worker/publish/consumer'
import type { PublishDeps } from '../src/worker/publish/deps'
import { dispatchDue } from '../src/worker/publish/dispatch'
import { rollupPost } from '../src/worker/publish/rollup'
import { runScheduled } from '../src/worker/publish/scheduled'
import { postRoutes } from '../src/worker/routes/posts'
import { addChannel, addPost } from './support/data'
import { createBatch, createTestEnv, type TestEnv } from './support/env'

const NOW = Date.UTC(2027, 0, 5, 9)
const MINUTE = 60_000

vi.setConfig({ testTimeout: 30_000 })

let t: TestEnv
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  for (const level of ['info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
  t = createTestEnv()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const logged = () => (['info', 'warn', 'error'] as const).flatMap((level) => vi.mocked(console[level]).mock.calls.map(([line]) => JSON.parse(line)))

/** An adapter that records its jobs. By default it does what real ones do: save, send, answer. */
function platform(publish?: (job: PublishJob, run: number) => Promise<PublishResult>, extra: Partial<PlatformAdapter> = {}) {
  const jobs: PublishJob[] = []
  const adapter: PlatformAdapter = {
    platform: 'x',
    publish: async (job) => {
      jobs.push(job)
      if (publish) return publish(job, jobs.length)
      await job.saveState({ step: 'sending' })
      return { kind: 'published', externalId: `ext-${jobs.length}`, url: 'https://x.com/1' }
    },
    ...extra,
  }
  const deps: PublishDeps = { fetch: () => Promise.reject(new Error('No network in tests')), adapterFor: () => adapter }
  return { deps, jobs }
}

const target = async (id: string) => (await t.db.select().from(schema.postTargets).where(eq(schema.postTargets.id, id)))[0]!
const post = async (id: string) => (await t.db.select().from(schema.posts).where(eq(schema.posts.id, id)))[0]!
const channel = async (id: string) => (await t.db.select().from(schema.channels).where(eq(schema.channels.id, id)))[0]!
const eventsOf = (id: string) => t.d1.rows<{ kind: string; message: string }>('SELECT kind, message FROM events WHERE target_id = ? ORDER BY id', id)
const kinds = (id: string) => eventsOf(id).map((event) => event.kind)

async function queuedTarget(values: Partial<typeof schema.postTargets.$inferSelect> & { body?: string } = {}) {
  const account = await addChannel(t.env, t.db)
  const { postId, targetIds } = await addPost(t.db, [account.id], { status: 'queued', nextRunAt: NOW, ...values })
  return { account, postId, id: targetIds[0]! }
}

async function consume(deps: PublishDeps, ...ids: string[]) {
  const { batch, settled } = createBatch(ids)
  await consumePublishBatch(batch, t.env, deps)
  return settled.flatMap((record) => Object.values(record))
}

describe('dispatch', () => {
  it('queues what is due, once, and leaves the rest', async () => {
    const account = await addChannel(t.env, t.db)
    const due = await addPost(t.db, [account.id], { status: 'scheduled', scheduledAt: NOW })
    const later = await addPost(t.db, [account.id], { status: 'scheduled', scheduledAt: NOW + 1 })
    const draft = await addPost(t.db, [account.id], { status: 'draft', scheduledAt: NOW - 1 })

    const counts = await Promise.all([dispatchDue(t.env, NOW), dispatchDue(t.env, NOW)])

    expect(counts[0]! + counts[1]!).toBe(1)
    expect(t.queue.messages.map((message) => message.body.targetId)).toEqual(due.targetIds)
    expect((await post(due.postId)).status).toBe('publishing')
    expect((await target(later.targetIds[0]!)).status).toBe('scheduled')
    expect((await target(draft.targetIds[0]!)).status).toBe('draft')
  })

  it('can send one post only', async () => {
    const account = await addChannel(t.env, t.db)
    await addPost(t.db, [account.id], { status: 'scheduled', scheduledAt: NOW })
    const wanted = await addPost(t.db, [account.id], { status: 'scheduled', scheduledAt: NOW })
    expect(await dispatchDue(t.env, NOW, wanted.postId)).toBe(1)
    expect(t.queue.messages.map((message) => message.body.targetId)).toEqual(wanted.targetIds)
  })

  it('works through a backlog of thousands within the limits of D1 and the queue', async () => {
    const account = await addChannel(t.env, t.db)
    t.d1.sqlite.exec(`
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 3000)
      INSERT INTO posts (id, body, status, scheduled_at, created_at, updated_at) SELECT 'p' || i, 'x', 'scheduled', ${NOW} - i, 1, 1 FROM n;
      INSERT INTO post_targets (id, post_id, channel_id, status, next_run_at, updated_at) SELECT 't-' || id, id, '${account.id}', 'scheduled', scheduled_at, 1 FROM posts;
    `)
    expect(await dispatchDue(t.env, NOW)).toBe(3000)
    expect(new Set(t.queue.messages.map((message) => message.body.targetId)).size).toBe(3000)
    // The longest overdue goes first.
    expect(t.queue.messages.slice(0, 100).some((message) => message.body.targetId === 't-p3000')).toBe(true)
    expect(t.d1.rows("SELECT DISTINCT status FROM posts")).toEqual([{ status: 'publishing' }])
  })

  it('puts posts back when the queue is down, whole, and sends them on the next run', async () => {
    const accounts = await Promise.all(Array.from({ length: 40 }, () => addChannel(t.env, t.db)))
    const ids = accounts.map((account) => account.id)
    const posts = [
      await addPost(t.db, ids, { status: 'scheduled', scheduledAt: NOW - 3 }),
      await addPost(t.db, ids, { status: 'scheduled', scheduledAt: NOW - 2 }),
      await addPost(t.db, ids, { status: 'scheduled', scheduledAt: NOW - 1 }),
    ]
    let sends = 0
    t.queue.beforeSend = () => {
      if (++sends > 1) throw new Error('Too Many Requests')
    }

    expect(await dispatchDue(t.env, NOW)).toBe(80)
    const states = await Promise.all(posts.map(async ({ postId, targetIds }) => [(await post(postId)).status, new Set((await Promise.all(targetIds.map(target))).map((row) => row.status))]))
    expect(states.filter(([status]) => status === 'publishing')).toHaveLength(2)
    expect(states.filter(([status]) => status === 'scheduled')).toEqual([['scheduled', new Set(['scheduled'])]])

    t.queue.beforeSend = () => {}
    expect(await dispatchDue(t.env, NOW + MINUTE)).toBe(40)
    expect(new Set(t.queue.messages.map((message) => message.body.targetId)).size).toBe(120)
  })

  it('never both edits and sends: an edit racing with dispatch gets the whole post or none of it', async () => {
    const accounts = await Promise.all([addChannel(t.env, t.db), addChannel(t.env, t.db)])
    const app = new Hono<AppEnv>().use(async (c, next) => {
      c.set('db', t.db)
      await next()
    })
    app.onError((error, c) => errorResponse(c, error))
    app.route('/', postRoutes)

    const seen = new Set<string>()
    for (let round = 0; round < 24; round++) {
      const { targetIds, postId } = await addPost(t.db, accounts.map((a) => a.id), { status: 'scheduled', scheduledAt: NOW })
      const late = async <T>(turns: number, run: () => T | Promise<T>) => {
        for (let i = 0; i < turns; i++) await new Promise((resolve) => setImmediate(resolve))
        return run()
      }
      const [sent, response] = await Promise.all([
        late(round % 12, () => dispatchDue(t.env, NOW)),
        app.request(`/posts/${postId}/unschedule`, { method: 'POST' }, t.env),
      ])
      const statuses = new Set((await Promise.all(targetIds.map(target))).map((row) => row.status))
      expect([sent, response.status, ...statuses]).toEqual(sent ? [2, 409, 'queued'] : [0, 200, 'draft'])
      seen.add(sent ? 'sent' : 'edited')
    }
    // Both orders really happened.
    expect(seen).toEqual(new Set(['sent', 'edited']))
  })
})

describe('consumer', () => {
  it('publishes with the text, media and credentials of the target', async () => {
    const account = await addChannel(t.env, t.db, { platform: 'bluesky', credentials: { token: 'secret' } })
    const { postId, targetIds } = await addPost(t.db, [account.id], {
      status: 'queued',
      nextRunAt: NOW,
      body: 'Shared',
      bodyOverride: 'Just for here',
      options: { blueskyLanguage: 'en' },
    })
    for (const [position, key] of ['b.jpg', 'a.jpg'].entries()) {
      t.bucket.objects.set(key, Uint8Array.from([1, 2, 3, 4, 5]))
      await t.db.insert(schema.media).values({ id: key, key, kind: 'image', mime: 'image/jpeg', filename: key, bytes: 5, ready: true, createdAt: 1 })
      await t.db.insert(schema.postMedia).values({ postId, mediaId: key, position })
    }
    const { deps, jobs } = platform(async (job) => {
      const [first] = job.media
      expect([...new Uint8Array(await first!.read(3, 100))]).toEqual([4, 5])
      expect((await first!.read(5, 100)).byteLength).toBe(0)
      expect((await new Response(await first!.stream()).arrayBuffer()).byteLength).toBe(5)
      await job.saveState({ step: 'sending' })
      return { kind: 'published', externalId: 'at://1', url: 'https://bsky.app/1' }
    })

    expect(await consume(deps, targetIds[0]!)).toEqual(['ack'])

    expect(jobs[0]).toMatchObject({ text: 'Just for here', credentials: { token: 'secret' }, options: { blueskyLanguage: 'en' }, state: null })
    expect(jobs[0]!.channel).toEqual({ id: account.id, externalId: account.externalId, handle: '@shop' })
    expect(jobs[0]!.media.map((item) => item.publicUrl)).toEqual(['https://runsheet.example/m/b.jpg', 'https://runsheet.example/m/a.jpg'])
    expect(await target(targetIds[0]!)).toMatchObject({ status: 'published', externalId: 'at://1', externalUrl: 'https://bsky.app/1', publishedAt: NOW, attempts: 1, nextRunAt: null })
    expect((await post(postId)).status).toBe('published')
    expect(eventsOf(targetIds[0]!)).toEqual([
      { kind: 'sent', message: 'Sending.' },
      { kind: 'published', message: 'Published.' },
    ])
    expect(JSON.stringify(logged())).not.toContain('secret')
  })

  it('sends once when two consumers race and when the message is delivered again later', async () => {
    const { id } = await queuedTarget()
    const { deps, jobs } = platform()
    expect(await Promise.all([consume(deps, id), consume(deps, id), consume(deps, id, id)])).toEqual([['ack'], ['ack'], ['ack', 'ack']])
    expect(await consume(deps, id)).toEqual(['ack'])
    expect(jobs).toHaveLength(1)
    expect(kinds(id)).toEqual(['sent', 'published'])
  })

  it.each(['draft', 'scheduled', 'publishing', 'published', 'failed', 'unknown'] as const)('ignores a message for a target that is %s', async (status) => {
    const { id } = await queuedTarget({ status, claimedAt: NOW })
    const { deps, jobs } = platform()
    expect(await consume(deps, id, 'deleted')).toEqual(['ack', 'ack'])
    expect(jobs).toHaveLength(0)
    expect((await target(id)).status).toBe(status)
  })

  it('waits out the backoff even if an old message turns up early', async () => {
    const { id } = await queuedTarget({ nextRunAt: NOW + 5 * MINUTE })
    const { deps, jobs } = platform()
    await consume(deps, id)
    expect(jobs).toHaveLength(0)
    vi.setSystemTime(NOW + 5 * MINUTE)
    await consume(deps, id)
    expect(jobs).toHaveLength(1)
  })

  it('keeps targets in one batch apart', async () => {
    const bad = await queuedTarget({ body: 'bad' })
    const good = await queuedTarget({ body: 'good' })
    const { deps } = platform(async (job) => {
      if (job.text === 'bad') throw new TypeError('boom')
      await job.saveState({})
      return { kind: 'published', externalId: '1', url: null }
    })
    expect(await consume(deps, bad.id, good.id)).toEqual(['ack', 'ack'])
    expect((await target(bad.id)).status).toBe('failed')
    expect((await target(good.id)).status).toBe('published')
  })

  it('retries a passing failure five times, further apart each time, then fails', async () => {
    const { id, postId } = await queuedTarget()
    // What adapters do: keep the upload, mark the send, and take the mark back when it is clearly refused.
    const { deps, jobs } = platform(async (job, run) => {
      await job.saveState({ upload: `u${run}`, sending: true })
      await job.saveState({ upload: `u${run}` })
      throw new PlatformError('unavailable', 'X is having trouble (503).', { retryable: true })
    })
    const delays: number[] = []
    for (let run = 1; run < 5; run++) {
      await consume(deps, id)
      expect(await target(id)).toMatchObject({ status: 'queued', attempts: run, state: { upload: `u${run}` }, errorCode: 'unavailable' })
      expect((await post(postId)).status).toBe('publishing')
      const [message] = t.queue.drain()
      expect(message!.body).toEqual({ targetId: id })
      expect((await target(id)).nextRunAt).toBe(Date.now() + message!.delaySeconds * 1_000)
      delays.push(message!.delaySeconds)
      vi.setSystemTime(Date.now() + message!.delaySeconds * 1_000)
    }
    for (const [index, base] of [60, 240, 960, 3840].entries()) {
      expect(delays[index]).toBeGreaterThanOrEqual(base)
      expect(delays[index]).toBeLessThanOrEqual(base * 1.25 + 1)
    }
    expect(eventsOf(id)[1]!.message).toBe('X is having trouble (503). Trying again in about a minute.')

    await consume(deps, id)
    expect(jobs).toHaveLength(5)
    expect(jobs.map((job) => job.state)).toEqual([null, { upload: 'u1' }, { upload: 'u2' }, { upload: 'u3' }, { upload: 'u4' }])
    expect(t.queue.messages).toHaveLength(0)
    expect(await target(id)).toMatchObject({ status: 'failed', nextRunAt: null, errorMessage: 'X is having trouble (503). We tried 5 times and stopped. Nothing was posted.' })
    expect((await post(postId)).status).toBe('attention')
  })

  it.each([
    ['as long as the platform asks', 7_200, 7_200, 9_001],
    ['but never longer than the queue can hold a message', 200_000, 86_400, 86_400],
  ])('waits %s', async (_, retryAfterSeconds, least, most) => {
    const { id } = await queuedTarget()
    const { deps } = platform(async () => {
      throw new PlatformError('rate_limited', 'X is limiting how often we can post.', { retryable: true, retryAfterSeconds })
    })
    await consume(deps, id)
    const [message] = t.queue.messages
    expect(message!.delaySeconds).toBeGreaterThanOrEqual(least)
    expect(message!.delaySeconds).toBeLessThanOrEqual(most)
  })

  it('never resends when the post may be live', async () => {
    const { id, postId } = await queuedTarget()
    const { deps, jobs } = platform(async (job) => {
      await job.saveState({ step: 'sending', container: '9' })
      throw new PlatformError('connection_lost', 'The connection to X dropped while the post was being sent. It may be live.', { delivered: 'maybe' })
    })
    await consume(deps, id)
    expect(await target(id)).toMatchObject({ status: 'unknown', errorCode: 'connection_lost', nextRunAt: null, state: { step: 'sending', container: '9' } })
    expect((await post(postId)).status).toBe('attention')
    expect(t.queue.messages).toHaveLength(0)

    vi.setSystemTime(NOW + 24 * 60 * MINUTE)
    await runScheduled(t.env, Date.now(), deps)
    await consume(deps, id)
    expect(t.queue.messages).toHaveLength(0)
    expect(jobs).toHaveLength(1)
  })

  describe('when the adapter can check whether an earlier send arrived', () => {
    const lost = () => new PlatformError('connection_lost', 'The connection to Bluesky dropped while the post was being sent.', { retryable: true, delivered: 'maybe' })
    const nextRun = async () => vi.setSystemTime((await target(id)).nextRunAt!)
    let id: string
    let accountId: string
    beforeEach(async () => {
      const queued = await queuedTarget()
      id = queued.id
      accountId = queued.account.id
    })

    it('goes again with the same state', async () => {
      const { deps, jobs } = platform(async (job, run) => {
        if (run === 2) return { kind: 'published', externalId: 'at://3kf', url: null }
        await job.saveState({ rkey: '3kf' })
        throw lost()
      })
      await consume(deps, id)
      expect(await target(id)).toMatchObject({ status: 'queued', state: { rkey: '3kf' } })
      expect(t.queue.drain()[0]!.delaySeconds).toBeGreaterThanOrEqual(60)
      expect(eventsOf(id).at(-1)).toEqual({ kind: 'retrying', message: 'The connection to Bluesky dropped while the post was being sent. Checking again in about a minute.' })
      await nextRun()
      await consume(deps, id)
      expect(jobs[1]!.state).toEqual({ rkey: '3kf' })
      expect(await target(id)).toMatchObject({ status: 'published', errorCode: null })
    })

    it('asks a person once the attempts run out', async () => {
      const { deps, jobs } = platform(async (job) => {
        await job.saveState({ rkey: '3kf' })
        throw lost()
      })
      for (let run = 0; run < 5; run++) {
        await consume(deps, id)
        if (run < 4) await nextRun()
      }
      expect(jobs).toHaveLength(5)
      expect(await target(id)).toMatchObject({ status: 'unknown', errorCode: 'connection_lost', nextRunAt: null, state: { rkey: '3kf' } })
    })

    it('stays in doubt when later runs fail for other reasons', async () => {
      const { deps, jobs } = platform(async (job, run) => {
        await job.saveState({ rkey: '3kf' })
        throw run === 1 ? lost() : new PlatformError('unavailable', 'Bluesky could not be reached.', { retryable: true })
      })
      for (let run = 0; run < 2; run++) {
        await consume(deps, id)
        await nextRun()
      }
      await t.db.update(schema.channels).set({ status: 'needs_reconnect' }).where(eq(schema.channels.id, accountId))
      await consume(deps, id)
      expect(jobs).toHaveLength(2)
      expect(await target(id)).toMatchObject({
        status: 'unknown',
        errorMessage: 'Shop needs reconnecting. Reconnect it under Accounts. An earlier try may have gone through, so check the account.',
      })
    })

    it('does not go again when nothing was saved to check with', async () => {
      const { deps } = platform(async () => {
        throw lost()
      })
      await consume(deps, id)
      expect((await target(id)).status).toBe('unknown')
      expect(t.queue.messages).toHaveLength(0)
    })
  })

  it('tells an unexpected error before sending from one after', async () => {
    const before = await queuedTarget({ body: 'before' })
    const after = await queuedTarget({ body: 'after' })
    const { deps } = platform(async (job) => {
      if (job.text === 'after') await job.saveState({ step: 'sending' })
      throw new TypeError('Cannot read properties of undefined')
    })
    await consume(deps, before.id, after.id)
    expect((await target(before.id)).status).toBe('failed')
    expect((await target(after.id)).status).toBe('unknown')
    expect((await target(before.id)).errorMessage).not.toContain('undefined')
  })

  it('fails without a retry when the platform refuses the content', async () => {
    const { id } = await queuedTarget()
    const { deps } = platform(async () => {
      throw new PlatformError('rejected', 'X refused this post: too long.')
    })
    await consume(deps, id)
    expect(await target(id)).toMatchObject({ status: 'failed', errorCode: 'rejected', errorMessage: 'X refused this post: too long.' })
    expect(eventsOf(id).at(-1)).toEqual({ kind: 'failed', message: 'X refused this post: too long.' })
    expect(t.queue.messages).toHaveLength(0)
  })

  it('tries again when storage or the database fails before sending, but not after', async () => {
    const { id, postId } = await queuedTarget()
    await t.db.insert(schema.media).values({ id: 'm', key: 'm.jpg', kind: 'image', mime: 'image/jpeg', filename: 'm.jpg', bytes: 5, ready: true, createdAt: 1 })
    await t.db.insert(schema.postMedia).values({ postId, mediaId: 'm', position: 0 })
    t.bucket.down = true
    const { deps } = platform(async (job, run) => {
      if (run === 2) await job.saveState({ step: 'sending' })
      await job.media[0]!.read(0, 5)
      return { kind: 'published', externalId: '1', url: null }
    })
    await consume(deps, id)
    expect(await target(id)).toMatchObject({ status: 'queued', errorMessage: 'm.jpg could not be read from storage.' })
    vi.setSystemTime(NOW + 10 * MINUTE)
    await consume(deps, id)
    expect((await target(id)).status).toBe('unknown')
  })

  it('tries again when the database fails while the sign-in is renewed', async () => {
    const { id, account } = await queuedTarget({ state: { upload: 'u1' } })
    await t.db.update(schema.channels).set({ tokenExpiresAt: NOW }).where(eq(schema.channels.id, account.id))
    const refresh = async () => ({ credentials: {}, tokenExpiresAt: null })
    const { deps, jobs } = platform(undefined, { refresh, refreshWithinMs: MINUTE })
    t.d1.beforeStatement = (sql) => {
      if (sql.startsWith('update "channels"')) throw new Error('D1 is overloaded')
    }
    await consume(deps, id)
    expect(jobs).toHaveLength(0)
    expect(await target(id)).toMatchObject({ status: 'queued', attempts: 1, state: { upload: 'u1' }, errorMessage: 'The sign-in for Shop could not be read.' })
  })

  it('does not send when it cannot record that it is about to', async () => {
    const { id } = await queuedTarget()
    let sent = false
    const { deps, jobs } = platform(async (job) => {
      await job.saveState({ step: 'sending' })
      sent = true
      return { kind: 'published', externalId: '1', url: null }
    })
    t.d1.beforeStatement = (sql) => {
      if (/set "state" = \? where/.test(sql)) throw new Error('D1 is overloaded')
    }
    await consume(deps, id)
    expect(jobs).toHaveLength(1)
    expect(sent).toBe(false)
    expect(await target(id)).toMatchObject({ status: 'queued', attempts: 1, state: null, errorMessage: 'The post could not be saved before sending.' })
  })

  it('records a published post even when the database fails for a moment', async () => {
    const { id } = await queuedTarget()
    const { deps, jobs } = platform()
    let failures = 0
    t.d1.beforeStatement = (sql) => {
      if (sql.includes('"external_id" = ?') && ++failures < 3) throw new Error('D1 is overloaded')
    }
    await consume(deps, id)
    expect(failures).toBe(3)
    expect((await target(id)).status).toBe('published')
    expect(kinds(id)).toEqual(['sent', 'published'])
    expect(jobs).toHaveLength(1)
  })

  it('hands the message back when the database is down before the claim', async () => {
    const { id } = await queuedTarget()
    const { deps, jobs } = platform()
    t.d1.beforeStatement = () => {
      throw new Error('D1 is down')
    }
    expect(await consume(deps, id)).toEqual(['retry'])
    t.d1.beforeStatement = () => {}
    expect(await consume(deps, id)).toEqual(['ack'])
    expect(jobs).toHaveLength(1)
  })

  it('checks back while the platform processes, saying so once', async () => {
    const { id } = await queuedTarget()
    const { deps, jobs } = platform(async (job, run) => {
      if (run < 4) return { kind: 'pending', state: { container: 'c1', seen: run }, retryInSeconds: 5, message: 'Instagram is processing the video.' }
      await job.saveState({ step: 'publishing' })
      return { kind: 'published', externalId: '1', url: null }
    })
    for (let run = 1; run < 4; run++) {
      await consume(deps, id)
      expect(await target(id)).toMatchObject({ status: 'waiting', attempts: 1, polls: run - 1 })
      const [message] = t.queue.drain()
      expect(message!.delaySeconds).toBe(5)
      vi.setSystemTime(Date.now() + 5_000)
    }
    await consume(deps, id)
    expect(jobs.map((job) => job.state)).toEqual([null, { container: 'c1', seen: 1 }, { container: 'c1', seen: 2 }, { container: 'c1', seen: 3 }])
    expect(kinds(id)).toEqual(['sent', 'waiting', 'published'])
  })

  it.each([
    ['quick to answer', 5],
    ['slow to answer', 900],
  ])('stops waiting after about an hour for a platform that is %s', async (_, retryInSeconds) => {
    const { id } = await queuedTarget()
    const { deps, jobs } = platform(async () => ({ kind: 'pending', state: {}, retryInSeconds, message: 'Processing.' }))
    for (let run = 0; run < 100 && (await target(id)).status !== 'failed'; run++) {
      await consume(deps, id)
      vi.setSystemTime(Date.now() + (t.queue.drain()[0]?.delaySeconds ?? 0) * 1_000)
    }
    const waited = (Date.now() - NOW) / MINUTE
    expect(waited).toBeGreaterThan(45)
    expect(waited).toBeLessThan(76)
    expect(jobs.length).toBeLessThanOrEqual(61)
    expect(await target(id)).toMatchObject({ status: 'failed', errorCode: 'media' })
    expect((await target(id)).errorMessage).toContain('X did not finish processing the media in about')
  })

  it('marks the account when the platform refuses the sign-in, and fails later posts without calling it', async () => {
    const { id, account } = await queuedTarget()
    const { deps, jobs } = platform(async () => {
      throw new PlatformError('auth', 'X no longer accepts this sign-in.')
    })
    await consume(deps, id)
    expect((await target(id)).status).toBe('failed')
    expect(await channel(account.id)).toMatchObject({ status: 'needs_reconnect', statusReason: 'X no longer accepts this sign-in.' })

    const next = await addPost(t.db, [account.id], { status: 'queued', nextRunAt: NOW })
    await consume(deps, next.targetIds[0]!)
    expect(jobs).toHaveLength(1)
    expect(await target(next.targetIds[0]!)).toMatchObject({ status: 'failed', errorCode: 'auth', errorMessage: 'Shop needs reconnecting. Reconnect it under Accounts.' })
  })

  it('goes again when the sign-in was refused only because it was replaced meanwhile', async () => {
    const { id, account } = await queuedTarget()
    const { deps } = platform(async () => {
      await t.db.update(schema.channels).set({ credentials: 'v1.newer.sign-in' }).where(eq(schema.channels.id, account.id))
      throw new PlatformError('auth', 'X no longer accepts this sign-in.')
    })
    await consume(deps, id)
    expect(await target(id)).toMatchObject({ status: 'queued', attempts: 1, errorCode: 'unavailable' })
    expect((await channel(account.id)).status).toBe('active')
  })

  it('reports an adapter that sends without saving first', async () => {
    const { id } = await queuedTarget()
    const { deps } = platform(async () => ({ kind: 'published', externalId: '1', url: null }))
    await consume(deps, id)
    expect(logged().map((line) => line.event)).toContain('adapter_skipped_save_state')
  })
})

describe('post status', () => {
  it('does not call a post scheduled, and so editable, once part of it is out', async () => {
    const accounts = await Promise.all([addChannel(t.env, t.db), addChannel(t.env, t.db)])
    const { postId, targetIds } = await addPost(t.db, accounts.map((a) => a.id), { status: 'scheduled', scheduledAt: NOW + MINUTE })
    expect((await post(postId)).status).toBe('scheduled')
    await t.db.update(schema.postTargets).set({ status: 'published' }).where(eq(schema.postTargets.id, targetIds[0]!))
    await rollupPost(t.db, postId)
    expect((await post(postId)).status).toBe('publishing')
  })
})

describe('sweep', () => {
  it('replaces queue messages that went missing, once per ten minutes', async () => {
    const lost = await queuedTarget({ nextRunAt: NOW - 11 * MINUTE })
    const lostPoll = await queuedTarget({ status: 'waiting', nextRunAt: NOW - 11 * MINUTE })
    const undated = await queuedTarget({ nextRunAt: null })
    await queuedTarget({ nextRunAt: NOW - 9 * MINUTE })
    await queuedTarget({ nextRunAt: NOW + MINUTE })
    const { deps } = platform()

    await runScheduled(t.env, NOW, deps)
    expect(new Set(t.queue.drain().map((message) => message.body.targetId))).toEqual(new Set([lost.id, lostPoll.id, undated.id]))
    await runScheduled(t.env, NOW + MINUTE - 1, deps)
    expect(t.queue.drain()).toHaveLength(0)
  })

  it('tries again next time when the queue refuses the replacement', async () => {
    const { id } = await queuedTarget({ nextRunAt: NOW - 11 * MINUTE })
    const { deps } = platform()
    t.queue.down = true
    await runScheduled(t.env, NOW, deps)
    t.queue.down = false
    await runScheduled(t.env, NOW + MINUTE, deps)
    expect(t.queue.messages.map((message) => message.body.targetId)).toEqual([id])
  })

  it('does not repeat messages for posts that were simply overdue when dispatched', async () => {
    const account = await addChannel(t.env, t.db)
    await addPost(t.db, [account.id], { status: 'scheduled', scheduledAt: NOW - 60 * MINUTE })
    await runScheduled(t.env, NOW, platform().deps)
    expect(t.queue.messages).toHaveLength(1)
  })

  /** A job that dies where `publish` hangs: the process is gone and nothing is written after. */
  async function crash(id: string, publish: (job: PublishJob) => Promise<void>) {
    await new Promise<void>((died) => {
      const { deps } = platform(async (job) => {
        await publish(job)
        died()
        return new Promise(() => {})
      })
      void consume(deps, id)
    })
  }

  it('sends again after a crash before sending', async () => {
    const { id, postId } = await queuedTarget()
    await crash(id, async () => {})
    const { deps, jobs } = platform()

    await runScheduled(t.env, NOW + 19 * MINUTE, deps)
    expect((await target(id)).status).toBe('publishing')

    vi.setSystemTime(NOW + 20 * MINUTE)
    await runScheduled(t.env, Date.now(), deps)
    expect((await target(id)).status).toBe('queued')
    expect(eventsOf(id).at(-1)).toEqual({ kind: 'retrying', message: 'The job stopped before the post was sent. Trying again in about a minute.' })
    vi.setSystemTime(Date.now() + t.queue.drain()[0]!.delaySeconds * 1_000)
    await consume(deps, id)
    expect(jobs).toHaveLength(1)
    expect((await post(postId)).status).toBe('published')
  })

  it('asks a person after a crash while sending', async () => {
    const { id, postId } = await queuedTarget()
    await crash(id, (job) => job.saveState({ step: 'sending' }))
    vi.setSystemTime(NOW + 20 * MINUTE)
    await runScheduled(t.env, Date.now(), platform().deps)
    expect(await target(id)).toMatchObject({ status: 'unknown', state: { step: 'sending' } })
    expect(kinds(id)).toEqual(['sent', 'unknown'])
    expect((await post(postId)).status).toBe('attention')
    expect(t.queue.messages).toHaveLength(0)
  })

  it('asks a person after a crash when an earlier attempt left progress behind', async () => {
    const { id } = await queuedTarget({ state: { upload: 'u1' }, attempts: 1 })
    await crash(id, async () => {})
    vi.setSystemTime(NOW + 20 * MINUTE)
    await runScheduled(t.env, Date.now(), platform().deps)
    expect(await target(id)).toMatchObject({ status: 'unknown', state: { upload: 'u1' } })
  })

  it('gives up on a post that crashes every time', async () => {
    const { id } = await queuedTarget({ attempts: 4 })
    await crash(id, async () => {})
    vi.setSystemTime(NOW + 20 * MINUTE)
    await runScheduled(t.env, Date.now(), platform().deps)
    expect((await target(id)).status).toBe('failed')
  })

  it('stops a job that comes back to life while another is sending its target', async () => {
    const { id } = await queuedTarget()
    const started = Promise.withResolvers<void>()
    const frozen = Promise.withResolvers<void>()
    let sends = 0
    const { deps } = platform(async (job, run) => {
      if (run === 1) {
        started.resolve()
        await frozen.promise
      } else {
        frozen.resolve()
        await slow
      }
      await job.saveState({ step: 'sending' })
      sends++
      return { kind: 'published', externalId: `ext-${run}`, url: null }
    })
    const slow = consume(deps, id)
    await started.promise

    vi.setSystemTime(NOW + 21 * MINUTE)
    await runScheduled(t.env, Date.now(), deps)
    vi.setSystemTime(Date.now() + 5 * MINUTE)
    await consume(deps, id)
    expect(sends).toBe(1)
    expect(await target(id)).toMatchObject({ status: 'published', externalId: 'ext-2' })
    expect(kinds(id)).toEqual(['sent', 'retrying', 'sent', 'published'])
  })

  it('drops expired sign-ins, and one failing part does not stop the others', async () => {
    const account = await addChannel(t.env, t.db)
    await addPost(t.db, [account.id], { status: 'scheduled', scheduledAt: NOW })
    await t.db.insert(schema.connectSessions).values([
      { id: 'old', provider: 'x', codeVerifier: 'v', expiresAt: NOW - 1 },
      { id: 'new', provider: 'x', codeVerifier: 'v', expiresAt: NOW + 1 },
    ])
    t.d1.beforeStatement = (sql) => {
      if (sql.includes('COALESCE')) throw new Error('D1 is overloaded')
    }
    await runScheduled(t.env, NOW, platform().deps)
    expect(t.queue.messages).toHaveLength(1)
    expect(t.d1.rows('SELECT id FROM connect_sessions')).toEqual([{ id: 'new' }])
    const runs = logged().filter((line) => line.event === 'scheduled_run')
    expect(runs).toHaveLength(1)
    expect(runs[0]).toMatchObject({ dispatched: 1, signInsDropped: 1 })
  })

  it('logs nothing when there was nothing to do', async () => {
    await runScheduled(t.env, NOW, platform().deps)
    expect(logged()).toEqual([])
  })
})
