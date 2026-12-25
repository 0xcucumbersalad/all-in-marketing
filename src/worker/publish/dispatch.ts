import { and, eq, inArray, lte, sql } from 'drizzle-orm'
import { type Db, getDb, inList, schema } from '../db'
import { describe, log } from '../lib/http'
import { MAX_DELAY_SECONDS } from './backoff'
import { rollupPosts } from './rollup'

const { postTargets } = schema

/** What travels through PUBLISH_QUEUE. The database holds everything else. */
export interface PublishMessage {
  targetId: string
}

interface DueTarget {
  id: string
  postId: string
}

/** The most messages one `sendBatch` accepts. */
export const QUEUE_BATCH = 100
const POSTS_PER_ROUND = 100
const MAX_ROUNDS = 100

/**
 * Claims every `scheduled` target due by `now` and hands each to the queue.
 * Pass `postId` to do this for one post only, as "Publish now" does.
 *
 * Returns how many were handed over. When the queue is down the rest go back
 * to `scheduled`, still due, so the next run picks them up.
 */
export async function dispatchDue(env: Env, now: number, postId?: string): Promise<number> {
  const db = getDb(env)
  let sent = 0
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const claimed = await claimDue(db, now, postId)
    if (claimed.length === 0) break
    const handedOver = await handOver(env, db, claimed)
    await rollupPosts(db, [...new Set(claimed.map((target) => target.postId))])
    sent += handedOver
    if (handedOver < claimed.length) break
  }
  return sent
}

/**
 * Whole posts at a time, earliest first. Editing pulls a post back with one
 * update on the same `scheduled` condition, so a post is either claimed
 * entirely or edited entirely.
 */
function claimDue(db: Db, now: number, postId?: string): Promise<DueTarget[]> {
  const due = and(eq(postTargets.status, 'scheduled'), lte(postTargets.nextRunAt, now), postId ? eq(postTargets.postId, postId) : undefined)
  const duePosts = db
    .select({ postId: postTargets.postId })
    .from(postTargets)
    .where(due)
    .groupBy(postTargets.postId)
    .orderBy(sql`MIN(${postTargets.nextRunAt})`)
    .limit(POSTS_PER_ROUND)
  return db
    .update(postTargets)
    // `next_run_at` is when the message is due, which the sweeper measures from.
    .set({ status: 'queued', nextRunAt: now, updatedAt: now })
    .where(and(due, inArray(postTargets.postId, duePosts)))
    .returning({ id: postTargets.id, postId: postTargets.postId })
}

async function handOver(env: Env, db: Db, targets: DueTarget[]): Promise<number> {
  const batches = packByPost(targets)
  let sent = 0
  for (const [index, batch] of batches.entries()) {
    try {
      await sendNow(env, batch.map((target) => target.id))
      sent += batch.length
    } catch (error) {
      const unsent = batches.slice(index).flat().map((target) => target.id)
      log('error', 'queue_send_failed', { targets: unsent.length, error: describe(error) })
      await db
        .update(postTargets)
        .set({ status: 'scheduled' })
        .where(and(inList(postTargets.id, unsent), eq(postTargets.status, 'queued')))
      break
    }
  }
  return sent
}

/** Fills queue batches without splitting a post, so a failed send never leaves one half claimed. A post has at most 50 targets. */
function packByPost(targets: DueTarget[]): DueTarget[][] {
  const batches: DueTarget[][] = []
  for (const post of Map.groupBy(targets, (target) => target.postId).values()) {
    const last = batches.at(-1)
    if (last && last.length + post.length <= QUEUE_BATCH) last.push(...post)
    else batches.push([...post])
  }
  return batches
}

/** One message per target, at most `QUEUE_BATCH` of them. */
export async function sendNow(env: Env, targetIds: string[]): Promise<void> {
  await env.PUBLISH_QUEUE.sendBatch(targetIds.map((targetId) => ({ body: { targetId } satisfies PublishMessage })))
}

/** A message that arrives at `runAt`. If the queue does not take it, the sweeper sends another. */
export async function sendAt(env: Env, targetId: string, runAt: number): Promise<void> {
  const delaySeconds = Math.min(Math.max(0, Math.ceil((runAt - Date.now()) / 1_000)), MAX_DELAY_SECONDS)
  try {
    await env.PUBLISH_QUEUE.send({ targetId } satisfies PublishMessage, { delaySeconds })
  } catch (error) {
    log('error', 'queue_send_failed', { targets: 1, error: describe(error) })
  }
}
