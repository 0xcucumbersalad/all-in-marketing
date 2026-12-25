import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Channel, TargetStatus } from '../src/shared/contract'
import { encryptJson } from '../src/worker/lib/crypto'
import { PlatformError } from '../src/worker/platforms/errors'
import type { PlatformAdapter } from '../src/worker/platforms/types'
import { errorCode, type Harness, harness, schema } from './connect-fakes'

const refresh = vi.hoisted(() => vi.fn<NonNullable<PlatformAdapter['refresh']>>())
vi.mock('../src/worker/platforms', () => ({
  getAdapter: ({ platform }: { platform: string }): PlatformAdapter => ({
    platform: 'x',
    publish: async () => ({ kind: 'published', externalId: '1', url: null }),
    // Facebook Page tokens cannot be renewed without the person.
    ...(platform === 'facebook' ? {} : { refreshWithinMs: 600_000, refresh }),
  }),
}))

const { channels, posts, postTargets } = schema
const HOUR = 3_600_000

let h: Harness
let browse: ReturnType<Harness['browser']>
beforeEach(() => {
  h = harness()
  browse = h.browser()
  refresh.mockReset()
})
afterEach(() => vi.restoreAllMocks())

async function addChannel(id: string, extra: Partial<typeof channels.$inferInsert> = {}) {
  const platform = extra.platform ?? 'x'
  const externalId = `ext-${id}`
  const credentials = await encryptJson({ accessToken: 'old' }, h.env.ENCRYPTION_KEY, `channel:${platform}:${externalId}`)
  await h.db.insert(channels).values({ id, platform, externalId, handle: `@${id}`, displayName: id, credentials, tokenExpiresAt: Date.now() + 2 * HOUR, createdAt: 1, updatedAt: 1, ...extra })
}
const channel = async (id: string) => (await h.db.select().from(channels).where(eq(channels.id, id)))[0]!

async function addPost(id: string, targets: Record<string, TargetStatus>) {
  const scheduledAt = Date.now() + 24 * HOUR
  await h.db.insert(posts).values({ id, body: 'Hello', status: 'scheduled', scheduledAt, createdAt: 1, updatedAt: 1 })
  for (const [channelId, status] of Object.entries(targets)) {
    await h.db.insert(postTargets).values({ id: `${id}-${channelId}`, postId: id, channelId, status, nextRunAt: scheduledAt, updatedAt: 1 })
  }
}
const post = async (id: string) => (await h.db.select().from(posts).where(eq(posts.id, id)))[0]!
const targetIds = async () => (await h.db.select({ id: postTargets.id }).from(postTargets)).map((row) => row.id).sort()

describe('disconnecting', () => {
  beforeEach(async () => {
    await addChannel('a')
    await addChannel('b')
  })

  it('wipes the sign-in and keeps the row and what was published', async () => {
    await addPost('past', { a: 'published' })
    expect((await browse('DELETE', '/api/channels/a')).status).toBe(204)
    expect(await channel('a')).toMatchObject({ status: 'disconnected', credentials: null, tokenExpiresAt: null })
    expect(await targetIds()).toEqual(['past-a'])
    expect(((await (await browse('GET', '/api/channels')).json()) as Channel[]).map((row) => row.id)).toEqual(['b'])
  })

  it('refuses while posts are booked on it, says how many, and changes nothing', async () => {
    await addPost('one', { a: 'scheduled' })
    await addPost('two', { a: 'queued', b: 'scheduled' })
    const response = await browse('DELETE', '/api/channels/a')
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: { code: 'has_scheduled', message: '2 posts are scheduled for a on X.' } })
    expect((await channel('a')).status).toBe('active')
    expect(await targetIds()).toEqual(['one-a', 'two-a', 'two-b'])
  })

  it('with force takes it out of those posts, and a post with no other account becomes a draft', async () => {
    await addPost('alone', { a: 'scheduled' })
    await addPost('shared', { a: 'scheduled', b: 'scheduled' })
    await addPost('past', { a: 'published' })
    expect((await browse('DELETE', '/api/channels/a?force=1')).status).toBe(204)
    expect(await targetIds()).toEqual(['past-a', 'shared-b'])
    expect(await post('alone')).toMatchObject({ status: 'draft', scheduledAt: null })
    expect(await post('shared')).toMatchObject({ status: 'scheduled', scheduledAt: expect.any(Number) })
    expect((await channel('a')).status).toBe('disconnected')
  })

  it.each(['publishing', 'waiting'] as const)('refuses, even with force, while a post is %s', async (status) => {
    await addPost('now', { a: status })
    expect(await errorCode(await browse('DELETE', '/api/channels/a?force=1'))).toBe('publishing')
    expect((await channel('a')).credentials).not.toBeNull()
  })
})

describe('checking a sign-in', () => {
  const check = async (id: string) => (await (await browse('POST', `/api/channels/${id}/check`)).json()) as Channel

  it('leaves a sign-in with time on it alone', async () => {
    await addChannel('a')
    expect(await check('a')).toMatchObject({ status: 'active', statusReason: null })
    expect(refresh).not.toHaveBeenCalled()
  })

  it('renews one that is about to run out, and stores it encrypted for the same account', async () => {
    await addChannel('a', { tokenExpiresAt: Date.now() + 1_000 })
    refresh.mockResolvedValue({ credentials: { accessToken: 'new' }, tokenExpiresAt: Date.now() + 2 * HOUR })
    const before = (await channel('a')).credentials
    const answer = await check('a')
    expect(answer.status).toBe('active')
    expect(JSON.stringify(answer)).not.toContain('credentials')
    expect(refresh.mock.calls[0]![0].credentials).toEqual({ accessToken: 'old' })
    expect((await channel('a')).credentials).not.toBe(before)
    expect((await channel('a')).refreshLockedUntil).toBeLessThanOrEqual(Date.now())
  })

  it('marks it for reconnecting when the platform turns it down', async () => {
    await addChannel('a', { tokenExpiresAt: Date.now() - 1 })
    refresh.mockRejectedValue(new PlatformError('auth', 'X ended this sign-in. Reconnect the account.'))
    expect(await check('a')).toMatchObject({ status: 'needs_reconnect', statusReason: 'X ended this sign-in. Reconnect the account.' })
  })

  it('changes nothing when the platform is down', async () => {
    await addChannel('a', { tokenExpiresAt: Date.now() - 1 })
    refresh.mockRejectedValue(new PlatformError('unavailable', 'X is having trouble (503).', { retryable: true }))
    const response = await browse('POST', '/api/channels/a/check')
    expect(response.status).toBe(503)
    expect((await channel('a')).status).toBe('active')
    expect((await channel('a')).refreshLockedUntil).toBeLessThanOrEqual(Date.now())
  })

  it('clears a warning only when a renewal proves the sign-in works', async () => {
    const refused = { status: 'needs_reconnect', statusReason: 'Refused.' } as const
    await addChannel('a', refused)
    await addChannel('page', { platform: 'facebook', tokenExpiresAt: null, ...refused })
    refresh.mockResolvedValue({ credentials: { accessToken: 'new' }, tokenExpiresAt: Date.now() + 2 * HOUR })
    expect(await check('a')).toMatchObject({ status: 'active', statusReason: null })
    expect(await check('page')).toMatchObject(refused)
  })

  it('asks to reconnect when time is up and it cannot be renewed', async () => {
    await addChannel('page', { platform: 'facebook', tokenExpiresAt: Date.now() - 1 })
    expect((await check('page')).statusReason).toContain('has run out')
  })

  it('refuses a sign-in copied from another account, without blaming the account', async () => {
    await addChannel('moved', { credentials: await encryptJson({}, h.env.ENCRYPTION_KEY, 'channel:x:someone-else') })
    const response = await browse('POST', '/api/channels/moved/check')
    expect(response.ok).toBe(false)
    expect(((await response.json()) as { error: { message: string } }).error.message).toContain('cannot be read')
    expect((await channel('moved')).status).toBe('active')
  })

  it('does not bring back an account that was disconnected while the platform was answering', async () => {
    await addChannel('a', { tokenExpiresAt: Date.now() - 1 })
    refresh.mockImplementation(async () => {
      await browse('DELETE', '/api/channels/a')
      return { credentials: { accessToken: 'new' }, tokenExpiresAt: Date.now() + 2 * HOUR }
    })
    expect((await browse('POST', '/api/channels/a/check')).status).toBe(404)
    expect(await channel('a')).toMatchObject({ status: 'disconnected', credentials: null })
  })

  it('always passes demo accounts', async () => {
    await addChannel('a', { isDemo: true, credentials: null, status: 'needs_reconnect' })
    expect((await check('a')).status).toBe('active')
    expect(refresh).not.toHaveBeenCalled()
  })
})

describe('demo accounts', () => {
  const addDemo = async () => (await (await browse('POST', '/api/channels/demo')).json()) as Channel[]

  it('adds one per platform once, and brings back one that was disconnected', async () => {
    const added = await addDemo()
    expect(added.map((row) => row.platform).sort()).toEqual(['bluesky', 'facebook', 'instagram', 'threads', 'x'])
    expect(added.every((row) => row.isDemo && row.status === 'active')).toBe(true)
    expect(await addDemo()).toEqual([])

    const x = added.find((row) => row.platform === 'x')!
    await browse('DELETE', `/api/channels/${x.id}`)
    expect((await addDemo()).map((row) => row.id)).toEqual([x.id])
  })
})
