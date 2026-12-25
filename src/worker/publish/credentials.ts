import { setTimeout as sleep } from 'node:timers/promises'
import { and, eq, lte, ne, sql } from 'drizzle-orm'
import { type Db, schema } from '../db'
import { decryptJson, encryptJson } from '../lib/crypto'
import { describe, log } from '../lib/http'
import { PlatformError } from '../platforms/errors'
import type { Fetcher, PlatformAdapter } from '../platforms/types'
import { liveDeps } from './deps'
import { persist } from './persist'

const { channels } = schema

type ChannelRow = typeof channels.$inferSelect
type Refresher<C> = Pick<PlatformAdapter<C>, 'refresh' | 'refreshWithinMs'>

/** Longer than a refresh can take, so the lock only runs out when its holder died. */
const LOCK_MS = 120_000
const WAIT_STEP_MS = 400
const WAIT_LIMIT_MS = 20_000

export interface SignIn<C> {
  credentials: C
  /** The ciphertext they came from, to tell later whether the channel still uses them. */
  stored: string | null
}

/**
 * The channel's credentials, refreshed first when they expire soon. Demo
 * accounts have none and get null.
 *
 * Throws PlatformError: `auth` when the platform refused the refresh (the
 * channel is then already marked `needs_reconnect`), or a retryable error when
 * it is worth trying again later.
 */
export async function freshCredentials<C>(env: Env, db: Db, channel: ChannelRow, adapter: Refresher<C>, fetcher: Fetcher = liveDeps.fetch): Promise<C> {
  return (await signIn(env, db, channel, adapter, fetcher)).credentials
}

/**
 * Refresh tokens can be single use, so only the job holding the lock spends
 * one. The others wait for it and read what it saved.
 */
export async function signIn<C>(env: Env, db: Db, channel: ChannelRow, adapter: Refresher<C>, fetcher: Fetcher): Promise<SignIn<C>> {
  if (channel.isDemo) return { credentials: null as C, stored: null }

  const giveUpAt = Date.now() + WAIT_LIMIT_MS
  let current = channel
  while (expiresSoon(current, adapter)) {
    const locked = await takeLock(db, current.id)
    if (locked) return refreshLocked(env, db, locked, adapter, fetcher)
    if (Date.now() >= giveUpAt) {
      throw new PlatformError('unavailable', `The sign-in for ${channel.displayName} is still being renewed.`, { retryable: true })
    }
    await sleep(WAIT_STEP_MS)
    const [latest] = await db.select().from(channels).where(eq(channels.id, channel.id))
    if (!latest || (latest.status !== 'active' && latest.status !== channel.status)) {
      throw new PlatformError('auth', latest?.statusReason ?? `${channel.displayName} is no longer connected.`)
    }
    current = latest
  }
  return { credentials: await decrypt<C>(env, db, current), stored: current.credentials }
}

const expiresSoon = <C>(channel: ChannelRow, { refresh, refreshWithinMs }: Refresher<C>) =>
  Boolean(refresh) && refreshWithinMs !== undefined && channel.tokenExpiresAt !== null && channel.tokenExpiresAt - Date.now() <= refreshWithinMs

/** Returns the row as it is once locked, because another job may have refreshed it since we read ours. */
async function takeLock(db: Db, channelId: string): Promise<ChannelRow | undefined> {
  const now = Date.now()
  const [locked] = await db
    .update(channels)
    .set({ refreshLockedUntil: now + LOCK_MS })
    .where(and(eq(channels.id, channelId), lte(channels.refreshLockedUntil, now)))
    .returning()
  return locked
}

/** Sets the lock to now rather than to 0, so it also says when the channel last had its turn. */
async function releaseLock(db: Db, locked: ChannelRow): Promise<void> {
  await db
    .update(channels)
    .set({ refreshLockedUntil: Date.now() })
    .where(and(eq(channels.id, locked.id), eq(channels.refreshLockedUntil, locked.refreshLockedUntil)))
    .catch((error) => log('warn', 'refresh_lock_not_released', { channelId: locked.id, error: describe(error) }))
}

async function refreshLocked<C>(env: Env, db: Db, locked: ChannelRow, adapter: Refresher<C>, fetcher: Fetcher): Promise<SignIn<C>> {
  try {
    const credentials = await decrypt<C>(env, db, locked)
    if (!adapter.refresh || !expiresSoon(locked, adapter)) return { credentials, stored: locked.credentials }

    let renewed: Awaited<ReturnType<typeof adapter.refresh>>
    try {
      renewed = await adapter.refresh({ env, fetch: fetcher, credentials })
    } catch (error) {
      return await withoutRefresh(db, locked, credentials, error)
    }

    // The old refresh token may be spent, so losing this write means losing the account.
    const stored = await encryptJson(renewed.credentials, env.ENCRYPTION_KEY, contextOf(locked))
    await persist(() =>
      db
        .update(channels)
        .set({ credentials: stored, tokenExpiresAt: renewed.tokenExpiresAt, updatedAt: Date.now() })
        // Not over a newer sign-in, if the person reconnected in the meantime.
        .where(and(eq(channels.id, locked.id), sameCredentials(locked.credentials))),
    )
    return { credentials: renewed.credentials, stored }
  } finally {
    await releaseLock(db, locked)
  }
}

/** The refresh failed. Carries on with the current token when it still works, otherwise throws. */
async function withoutRefresh<C>(db: Db, locked: ChannelRow, credentials: C, error: unknown): Promise<SignIn<C>> {
  const worksForNow = locked.tokenExpiresAt !== null && locked.tokenExpiresAt - Date.now() > 60_000
  // `rejected` is a refusal we do not recognise. It only counts against the sign-in once there is no working token left.
  if (error instanceof PlatformError && (error.code === 'auth' || (error.code === 'rejected' && !worksForNow))) {
    if (await flagForReconnect(db, locked.id, locked.credentials, error.message)) throw new PlatformError('auth', error.message)
    throw new PlatformError('unavailable', `The sign-in for ${locked.displayName} changed while it was being renewed.`, { retryable: true })
  }
  log('warn', 'token_refresh_failed', { channelId: locked.id, platform: locked.platform, error: describe(error) })
  if (worksForNow) return { credentials, stored: locked.credentials }
  throw error instanceof PlatformError ? error : new PlatformError('internal', `The sign-in for ${locked.displayName} could not be renewed.`, { retryable: true })
}

const contextOf = (channel: ChannelRow) => `channel:${channel.platform}:${channel.externalId}`

async function decrypt<C>(env: Env, db: Db, channel: ChannelRow): Promise<C> {
  if (channel.credentials === null) {
    const reason = `${channel.displayName} has no saved sign-in. Reconnect it.`
    await flagForReconnect(db, channel.id, null, reason)
    throw new PlatformError('auth', reason)
  }
  try {
    return await decryptJson<C>(channel.credentials, env.ENCRYPTION_KEY, contextOf(channel))
  } catch (error) {
    // Not flagged: this is our key, and putting the right one back fixes every account at once.
    log('error', 'credentials_unreadable', { channelId: channel.id, error: describe(error) })
    throw new PlatformError('internal', `The saved sign-in for ${channel.displayName} cannot be read. Restore the ENCRYPTION_KEY it was saved with, or reconnect the account.`)
  }
}

const sameCredentials = (stored: string | null) => sql`${channels.credentials} IS ${stored}`

/** Marks a channel `needs_reconnect`. False when it has newer credentials than the ones that were refused, or was disconnected. */
export async function flagForReconnect(db: Db, channelId: string, refused: string | null, reason: string): Promise<boolean> {
  const flagged = await db
    .update(channels)
    .set({ status: 'needs_reconnect', statusReason: reason, updatedAt: Date.now() })
    .where(and(eq(channels.id, channelId), sameCredentials(refused), ne(channels.status, 'disconnected')))
    .returning({ id: channels.id })
  return flagged.length > 0
}
