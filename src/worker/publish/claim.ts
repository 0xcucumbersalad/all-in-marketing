import { and, eq, inArray, isNull, lte, or, type SQL, sql } from 'drizzle-orm'
import type { EventKind } from '../../shared/contract'
import { type Db, schema } from '../db'
import type { PlatformErrorCode } from '../platforms/errors'
import { persist } from './persist'
import { rollupPost } from './rollup'

// Every write that keeps a post from going out twice is in this file.
//
// A target belongs to one job from `claimTarget` until `settle`. Two columns
// carry the proof:
//
// - `claimed_at` says whose it is. It grows with each claim and is never
//   cleared, so a job that lost its claim cannot write anything any more, not
//   even the note that it is about to send.
// - `state` says how far it got. Adapters save it before the step that makes
//   the post public, so if a job dies while it is null, nothing was sent and
//   the target can run again. If it is set, only a person can tell.
//
// `state` also carries uploads and containers from one automatic retry to the
// next. Only the adapter writes it here. Clearing it is up to the routes, for a
// new schedule or a manual retry.

const { events, postTargets } = schema

export type TargetRow = typeof postTargets.$inferSelect

export interface Claim {
  id: string
  postId: string
  claimedAt: number
}

export type Outcome =
  | { status: 'published'; externalId: string; url: string | null }
  | { status: 'waiting'; state: Record<string, unknown>; runAt: number; announce: string | null }
  | { status: 'queued'; code: PlatformErrorCode; message: string; runAt: number; announce: string }
  | { status: 'failed' | 'unknown'; code: PlatformErrorCode; message: string }

/** Queue delays are whole seconds and clocks differ a little, so a message may arrive just before its time. */
const EARLY_MS = 5_000

/** A claim number higher than any this target has had. */
const nextClaim = (now: number) => sql`MAX(${now}, COALESCE(${postTargets.claimedAt}, 0) + 1)`

const holding = (claim: Claim) =>
  and(eq(postTargets.id, claim.id), eq(postTargets.status, 'publishing'), eq(postTargets.claimedAt, claim.claimedAt))

/** Adds an event for each target that matches. In a batch, put it before the update that changes what matches. */
const recordEvent = (db: Db, where: SQL | undefined, kind: EventKind, message: string | SQL, at: number) =>
  // Raw SQL has to go through `insert` here: Drizzle cannot bind parameters of `db.run` in a D1 batch. The first column is the event's own id.
  db.insert(events).select(sql`SELECT NULL, post_id, id, ${kind}, ${message}, ${at} FROM post_targets WHERE ${where}`)

export const toClaim = (row: Pick<TargetRow, 'id' | 'postId' | 'claimedAt'>): Claim => ({
  id: row.id,
  postId: row.postId,
  claimedAt: row.claimedAt!,
})

/**
 * Takes a target for this job. Null when another job has it, it was pulled
 * back for editing, it is finished, or its next run is still ahead.
 */
export async function claimTarget(db: Db, targetId: string, now: number): Promise<TargetRow | null> {
  const ready = and(
    eq(postTargets.id, targetId),
    inArray(postTargets.status, ['queued', 'waiting']),
    or(isNull(postTargets.nextRunAt), lte(postTargets.nextRunAt, now + EARLY_MS)),
  )
  const isNewAttempt = eq(postTargets.status, 'queued')
  const [, rows] = await db.batch([
    recordEvent(db, and(ready, isNewAttempt), 'sent', sql`CASE WHEN attempts = 0 THEN 'Sending.' ELSE 'Sending again.' END`, now),
    db
      .update(postTargets)
      .set({
        status: 'publishing',
        claimedAt: nextClaim(now),
        nextRunAt: now,
        attempts: sql`${postTargets.attempts} + (${isNewAttempt})`,
        polls: sql`CASE WHEN ${isNewAttempt} THEN 0 ELSE ${postTargets.polls} + 1 END`,
        updatedAt: now,
      })
      .where(ready)
      .returning(),
  ])
  return rows[0] ?? null
}

/** Saves an adapter's progress. Throws when the claim is gone, so the job stops before sending. */
export async function saveProgress(db: Db, claim: Claim, state: Record<string, unknown>): Promise<void> {
  const held = await persist(() => db.update(postTargets).set({ state }).where(holding(claim)).returning({ id: postTargets.id }))
  if (held.length === 0) throw new Error('Another job took over this target.')
}

/** Ends a claim: status, event and post status together or not at all. False when the claim was already lost. */
export async function settle(db: Db, claim: Claim, outcome: Outcome, now: number): Promise<boolean> {
  const event = eventFor(outcome)
  const update = db
    .update(postTargets)
    .set({ status: outcome.status, updatedAt: now, ...columnsFor(outcome, now) })
    .where(holding(claim))
    .returning({ id: postTargets.id })
  const rollup = rollupPost(db, claim.postId)

  return persist(async () => {
    if (!event) return (await db.batch([update, rollup]))[0].length > 0
    return (await db.batch([recordEvent(db, holding(claim), event.kind, event.message, now), update, rollup]))[1].length > 0
  })
}

function columnsFor(outcome: Outcome, now: number): Partial<TargetRow> {
  switch (outcome.status) {
    case 'published':
      return {
        externalId: outcome.externalId,
        externalUrl: outcome.url,
        publishedAt: now,
        nextRunAt: null,
        errorCode: null,
        errorMessage: null,
      }
    case 'waiting':
      return { state: outcome.state, nextRunAt: outcome.runAt, errorCode: null, errorMessage: null }
    case 'queued':
      return { nextRunAt: outcome.runAt, errorCode: outcome.code, errorMessage: outcome.message }
    case 'failed':
    case 'unknown':
      return { nextRunAt: null, errorCode: outcome.code, errorMessage: outcome.message }
  }
}

function eventFor(outcome: Outcome): { kind: EventKind; message: string } | null {
  switch (outcome.status) {
    case 'published':
      return { kind: 'published', message: 'Published.' }
    case 'waiting':
      return outcome.announce === null ? null : { kind: 'waiting', message: outcome.announce }
    case 'queued':
      return { kind: 'retrying', message: outcome.announce }
    default:
      return { kind: outcome.status, message: outcome.message }
  }
}

/** Takes over targets whose job started before `cutoff` and never finished. Their old job, if it is somehow alive, can no longer send. */
export function takeOverStuck(db: Db, cutoff: number, now: number, limit: number): Promise<TargetRow[]> {
  const stuck = db
    .select({ id: postTargets.id })
    .from(postTargets)
    .where(and(eq(postTargets.status, 'publishing'), lte(sql`COALESCE(${postTargets.claimedAt}, 0)`, cutoff)))
    .limit(limit)
  return db
    .update(postTargets)
    .set({ claimedAt: nextClaim(now) })
    .where(and(inArray(postTargets.id, stuck), eq(postTargets.status, 'publishing')))
    .returning()
}
