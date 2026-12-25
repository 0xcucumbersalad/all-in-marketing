import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { schema } from '../src/worker/db'
import { decryptJson } from '../src/worker/lib/crypto'
import { PlatformError } from '../src/worker/platforms/errors'
import type { PlatformAdapter } from '../src/worker/platforms/types'
import { freshCredentials } from '../src/worker/publish/credentials'
import { runScheduled } from '../src/worker/publish/scheduled'
import { addChannel } from './support/data'
import { createTestEnv, type TestEnv } from './support/env'

interface Tokens {
  access: string
  refresh: string
}

vi.setConfig({ testTimeout: 30_000 })

const MINUTE = 60_000
const OLD: Tokens = { access: 'a1', refresh: 'r1' }

let t: TestEnv
beforeEach(() => {
  for (const level of ['info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
  t = createTestEnv()
})
afterEach(() => void vi.restoreAllMocks())

const channel = async (id: string) => (await t.db.select().from(schema.channels).where(eq(schema.channels.id, id)))[0]!
const saved = async (id: string) => {
  const row = await channel(id)
  return decryptJson<Tokens>(row.credentials!, t.env.ENCRYPTION_KEY, `channel:${row.platform}:${row.externalId}`)
}
const expiring = (minutes = 5) => addChannel(t.env, t.db, { credentials: OLD, tokenExpiresAt: Date.now() + minutes * MINUTE })

/** Refresh tokens that work once, like X's. */
function singleUse() {
  let valid = 1
  const spent: string[] = []
  const adapter: Pick<PlatformAdapter<Tokens>, 'refresh' | 'refreshWithinMs'> = {
    refreshWithinMs: 10 * MINUTE,
    refresh: async ({ credentials }) => {
      spent.push(credentials.refresh)
      await new Promise((resolve) => setTimeout(resolve, 50))
      if (credentials.refresh !== `r${valid}`) throw new PlatformError('auth', 'X no longer accepts this sign-in.')
      valid++
      return { credentials: { access: `a${valid}`, refresh: `r${valid}` }, tokenExpiresAt: Date.now() + 120 * MINUTE }
    },
  }
  return { adapter, spent }
}

const failing = (error: Error) => ({ refreshWithinMs: 10 * MINUTE, refresh: () => Promise.reject(error) })

describe('freshCredentials', () => {
  it('leaves a token alone that has time left', async () => {
    const { adapter, spent } = singleUse()
    expect(await freshCredentials(t.env, t.db, await expiring(11), adapter)).toEqual(OLD)
    expect(spent).toEqual([])
  })

  it('spends a refresh token once when several jobs need it at the same time', async () => {
    const { adapter, spent } = singleUse()
    const row = await expiring()
    const all = await Promise.all(Array.from({ length: 5 }, () => freshCredentials(t.env, t.db, row, adapter)))
    expect(spent).toEqual(['r1'])
    expect(all).toEqual(Array(5).fill({ access: 'a2', refresh: 'r2' }))
    expect(await saved(row.id)).toEqual({ access: 'a2', refresh: 'r2' })
    expect(await channel(row.id)).toMatchObject({ status: 'active' })
    expect((await channel(row.id)).tokenExpiresAt).toBeGreaterThan(Date.now() + 100 * MINUTE)
  })

  it('uses what another job saved when its own copy of the channel is out of date', async () => {
    const { adapter, spent } = singleUse()
    const stale = await expiring()
    await freshCredentials(t.env, t.db, stale, adapter)
    expect(await freshCredentials(t.env, t.db, stale, adapter)).toEqual({ access: 'a2', refresh: 'r2' })
    expect(spent).toEqual(['r1'])
  })

  it('takes over a lock whose holder died', async () => {
    const { adapter } = singleUse()
    const row = await expiring()
    await t.db.update(schema.channels).set({ refreshLockedUntil: Date.now() + 600 })
    expect(await freshCredentials(t.env, t.db, row, adapter)).toEqual({ access: 'a2', refresh: 'r2' })
  })

  it('keeps the new tokens even when the database fails for a moment', async () => {
    const { adapter } = singleUse()
    const row = await expiring()
    let failures = 0
    t.d1.beforeStatement = (sql) => {
      if (sql.includes('"credentials" = ?') && ++failures < 3) throw new Error('D1 is overloaded')
    }
    await freshCredentials(t.env, t.db, row, adapter)
    expect(await saved(row.id)).toEqual({ access: 'a2', refresh: 'r2' })
  })

  it('marks the channel when the refresh is refused, and tells the jobs that were waiting', async () => {
    const row = await expiring()
    const adapter = failing(new PlatformError('auth', 'X no longer accepts this sign-in.'))
    const results = await Promise.allSettled([freshCredentials(t.env, t.db, row, adapter), freshCredentials(t.env, t.db, row, adapter)])
    for (const result of results) expect(result).toMatchObject({ status: 'rejected', reason: { code: 'auth', message: 'X no longer accepts this sign-in.' } })
    expect(await channel(row.id)).toMatchObject({ status: 'needs_reconnect', statusReason: 'X no longer accepts this sign-in.' })
  })

  it('does not undo a reconnect that happened during the refresh', async () => {
    const row = await expiring()
    const reconnect = () => t.db.update(schema.channels).set({ credentials: 'v1.from.reconnecting', tokenExpiresAt: null }).where(eq(schema.channels.id, row.id))
    const refused = freshCredentials(t.env, t.db, row, {
      refreshWithinMs: 10 * MINUTE,
      refresh: async () => {
        await reconnect()
        throw new PlatformError('auth', 'X no longer accepts this sign-in.')
      },
    })
    await expect(refused).rejects.toMatchObject({ retryable: true })
    expect(await channel(row.id)).toMatchObject({ status: 'active', credentials: 'v1.from.reconnecting' })
  })

  it('carries on with a token that still works when the platform is down, otherwise asks for a retry', async () => {
    const adapter = failing(new PlatformError('unavailable', 'X could not be reached.', { retryable: true }))
    expect(await freshCredentials(t.env, t.db, await expiring(5), adapter)).toEqual(OLD)
    const expired = await expiring(-1)
    await expect(freshCredentials(t.env, t.db, expired, adapter)).rejects.toMatchObject({ code: 'unavailable', retryable: true })
    expect(await channel(expired.id)).toMatchObject({ status: 'active' })
    // The lock is free again at once.
    expect((await channel(expired.id)).refreshLockedUntil).toBeLessThanOrEqual(Date.now())
  })

  it('says what to do when the encryption key changed, without marking every account', async () => {
    const row = await addChannel(t.env, t.db, { credentials: OLD })
    const env = { ...t.env, ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64') }
    await expect(freshCredentials(env, t.db, row, {})).rejects.toMatchObject({ code: 'internal', retryable: false })
    expect((await channel(row.id)).status).toBe('active')
  })

  it('gives demo accounts null', async () => {
    const row = await addChannel(t.env, t.db, { isDemo: true, credentials: null })
    expect(await freshCredentials(t.env, t.db, row, {})).toBeNull()
  })
})

describe('refresh on schedule', () => {
  it('refreshes a few expiring tokens per run, and failing ones do not hold up the rest', async () => {
    const rows = await Promise.all(Array.from({ length: 7 }, () => expiring()))
    const later = await expiring(60)
    const offline = await addChannel(t.env, t.db, { status: 'needs_reconnect', credentials: OLD, tokenExpiresAt: Date.now() })
    const tried: string[] = []
    const adapter: PlatformAdapter<Tokens> = {
      platform: 'x',
      publish: () => Promise.reject(new Error('Not used')),
      ...failing(new PlatformError('unavailable', 'X could not be reached.', { retryable: true })),
    }
    const refresh = adapter.refresh!
    adapter.refresh = (input) => {
      tried.push(input.credentials.access)
      return refresh(input)
    }
    const deps = { fetch, adapterFor: ({ platform }: { platform: string }) => (platform === 'x' ? adapter : { ...adapter, refresh: undefined }) as PlatformAdapter }

    await runScheduled(t.env, Date.now(), deps)
    expect(tried).toHaveLength(5)
    await runScheduled(t.env, Date.now(), deps)
    expect(tried).toHaveLength(10)

    const turns = await Promise.all(rows.map((row) => channel(row.id)))
    expect(turns.every((row) => row.refreshLockedUntil > 0)).toBe(true)
    expect((await channel(later.id)).refreshLockedUntil).toBe(0)
    expect((await channel(offline.id)).refreshLockedUntil).toBe(0)
  })
})
