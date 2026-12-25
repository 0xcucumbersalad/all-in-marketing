import { and, asc, eq, inArray, isNotNull, lte, or, sql } from 'drizzle-orm'
import { PLATFORM_IDS } from '../../shared/platforms'
import { type Db, inList, schema } from '../db'
import { describe, log } from '../lib/http'
import type { PlatformAdapter } from '../platforms/types'
import { retryOrGiveUp } from './backoff'
import { type Outcome, settle, takeOverStuck, type TargetRow, toClaim } from './claim'
import { freshCredentials } from './credentials'
import { mayHaveSent, type PublishDeps } from './deps'
import { QUEUE_BATCH, sendAt, sendNow } from './dispatch'

const { channels, connectSessions, postTargets } = schema

/** Queue messages rarely run this late, so the message is probably gone. A second one is harmless if it is not. */
const LOST_AFTER_MS = 10 * 60_000
/** A consumer is stopped after 15 minutes, so a job this old is dead. */
const STUCK_AFTER_MS = 20 * 60_000
const RESEND_PER_RUN = 500
const STUCK_PER_RUN = 50
const REFRESH_PER_RUN = 5

/** Sends a new queue message for each target whose message should have run by now. */
export async function resendLost(env: Env, db: Db, now: number): Promise<number> {
  const overdue = and(
    inArray(postTargets.status, ['queued', 'waiting']),
    lte(sql`COALESCE(${postTargets.nextRunAt}, ${postTargets.updatedAt})`, now - LOST_AFTER_MS),
  )
  const rows = await db.select({ id: postTargets.id }).from(postTargets).where(overdue).limit(RESEND_PER_RUN)
  for (let start = 0; start < rows.length; start += QUEUE_BATCH) {
    const ids = rows.slice(start, start + QUEUE_BATCH).map((row) => row.id)
    await sendNow(env, ids)
    // After sending, so a failed send is tried again on the next run. Only where nothing has picked it up since.
    await db.update(postTargets).set({ nextRunAt: now }).where(and(inList(postTargets.id, ids), overdue))
  }
  return rows.length
}

/** Settles targets whose job died: sends them again when nothing went out, otherwise asks a person to look. */
export async function recoverStuck(env: Env, db: Db, now: number, deps: PublishDeps): Promise<number> {
  const stuck = await takeOverStuck(db, now - STUCK_AFTER_MS, now, STUCK_PER_RUN)
  const owners = await db
    .select({ id: channels.id, platform: channels.platform, isDemo: channels.isDemo })
    .from(channels)
    .where(inList(channels.id, [...new Set(stuck.map((target) => target.channelId))]))
  for (const target of stuck) {
    const owner = owners.find((channel) => channel.id === target.channelId)
    const outcome = afterCrash(target, owner && deps.adapterFor(owner))
    const held = await settle(db, toClaim(target), outcome, now)
    if (held && outcome.status === 'queued') await sendAt(env, target.id, outcome.runAt)
  }
  return stuck.length
}

function afterCrash(target: TargetRow, adapter: PlatformAdapter | undefined): Outcome {
  if (mayHaveSent(adapter, target.state)) {
    return { status: 'unknown', code: 'connection_lost', message: 'The job stopped while the post was being sent. It may be live, so check the account.' }
  }
  return retryOrGiveUp(target, { code: 'internal', reason: 'The job stopped before the post was sent.' })
}

/** Refreshes a few tokens that expire soon, so publishing rarely has to wait for it. */
export async function refreshExpiring(env: Env, db: Db, now: number, deps: PublishDeps): Promise<number> {
  const expiring = PLATFORM_IDS.flatMap((platform) => {
    const { refresh, refreshWithinMs } = deps.adapterFor({ platform, isDemo: false })
    if (!refresh || refreshWithinMs === undefined) return []
    return [and(eq(channels.platform, platform), lte(channels.tokenExpiresAt, now + refreshWithinMs))]
  })
  if (expiring.length === 0) return 0
  const rows = await db
    .select()
    .from(channels)
    .where(
      and(
        eq(channels.status, 'active'),
        eq(channels.isDemo, false),
        isNotNull(channels.credentials),
        lte(channels.refreshLockedUntil, now),
        or(...expiring),
      ),
    )
    // Least recently tried first, so a few that keep failing do not hold up the rest.
    .orderBy(asc(channels.refreshLockedUntil))
    .limit(REFRESH_PER_RUN)
  const refreshed = await Promise.all(
    rows.map((channel) =>
      freshCredentials(env, db, channel, deps.adapterFor(channel), deps.fetch).then(
        () => 1,
        (error) => {
          log('warn', 'token_refresh_failed', { channelId: channel.id, platform: channel.platform, error: describe(error) })
          return 0
        },
      ),
    ),
  )
  return refreshed.reduce<number>((total, one) => total + one, 0)
}

export async function dropExpiredSignIns(db: Db, now: number): Promise<number> {
  const dropped = await db.delete(connectSessions).where(lte(connectSessions.expiresAt, now)).returning({ id: connectSessions.id })
  return dropped.length
}
