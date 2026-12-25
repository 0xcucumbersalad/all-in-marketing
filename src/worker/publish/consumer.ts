import { PLATFORMS } from '../../shared/platforms'
import { type Db, getDb } from '../db'
import { describe, log } from '../lib/http'
import { withSettings } from '../lib/settings'
import { PlatformError } from '../platforms/errors'
import type { PlatformAdapter, PublishResult } from '../platforms/types'
import { inWords, isInDoubt, MAX_POLLS, MAX_WAIT_MS, pollDelay, retryOrGiveUp } from './backoff'
import { claimTarget, type Outcome, saveProgress, settle, type TargetRow, toClaim } from './claim'
import { flagForReconnect, signIn } from './credentials'
import { liveDeps, mayHaveSent, type PublishDeps } from './deps'
import { type PublishMessage, sendAt } from './dispatch'
import { loadJob, StorageError, toPublishMedia } from './job'

/** Queue handler: publishes one target per message, all at once. */
export async function consumePublishBatch(batch: MessageBatch<PublishMessage>, env: Env, deps: PublishDeps = liveDeps): Promise<void> {
  const db = getDb(env)
  const ready = withSettings(env, db)
  await Promise.all(
    batch.messages.map(async (message) => {
      try {
        await publishTarget(await ready, db, message.body.targetId, deps)
        message.ack()
      } catch (error) {
        // The database is out of reach. Running the message again is safe: only an unclaimed target can be claimed.
        log('error', 'publish_job_broke', { targetId: message.body.targetId, error: describe(error) })
        message.retry({ delaySeconds: 30 })
      }
    }),
  )
}

async function publishTarget(env: Env, db: Db, targetId: string, deps: PublishDeps): Promise<void> {
  const startedAt = Date.now()
  const target = await claimTarget(db, targetId, startedAt)
  if (!target) return

  const outcome = await attempt(env, db, target, deps)
  const held = await settle(db, toClaim(target), outcome, Date.now())
  log(held ? 'info' : 'warn', held ? 'publish' : 'publish_claim_lost', {
    targetId,
    outcome: outcome.status,
    attempt: target.attempts,
    code: 'code' in outcome ? outcome.code : undefined,
    externalId: 'externalId' in outcome ? outcome.externalId : undefined,
    ms: Date.now() - startedAt,
  })
  if (held && (outcome.status === 'waiting' || outcome.status === 'queued')) await sendAt(env, targetId, outcome.runAt)
}

/** Runs the adapter once. Never throws: whatever goes wrong becomes an outcome. */
async function attempt(env: Env, db: Db, target: TargetRow, deps: PublishDeps): Promise<Outcome> {
  const progress: Progress = { state: target.state, saved: false }
  try {
    const { channel, text, files, waitingSince } = await loadJob(db, target)
    if (channel.status !== 'active') {
      throw new PlatformError('auth', `${channel.displayName} ${channel.status === 'disconnected' ? 'is no longer connected' : 'needs reconnecting'}. Reconnect it under Accounts.`)
    }
    const adapter = deps.adapterFor(channel)
    progress.adapter = adapter
    const { credentials, stored } = await signIn<unknown>(env, db, channel, adapter, deps.fetch).catch((error) => {
      if (error instanceof PlatformError) throw error
      log('error', 'sign_in_failed', { channelId: channel.id, error: describe(error) })
      throw new StorageError(`The sign-in for ${channel.displayName} could not be read.`)
    })

    let result: PublishResult
    try {
      result = await adapter.publish({
        env,
        fetch: deps.fetch,
        channel: { id: channel.id, externalId: channel.externalId, handle: channel.handle },
        credentials,
        text,
        media: files.map((file) => toPublishMedia(env, file)),
        options: target.options,
        state: target.state,
        saveState: async (state) => {
          await saveProgress(db, toClaim(target), state).catch((error) => {
            log('error', 'publish_state_not_saved', { targetId: target.id, error: describe(error) })
            throw new StorageError('The post could not be saved before sending.')
          })
          progress.saved = true
          progress.state = state
        },
      })
    } catch (error) {
      throw await checkSignIn(db, channel, stored, error)
    }

    if (result.kind === 'pending') return whenPending(result, target, waitingSince ?? Date.now(), PLATFORMS[channel.platform].name)
    if (progress.state === null && !channel.isDemo) {
      // Harmless now, but had this job died after sending, it would have been sent again.
      log('error', 'adapter_skipped_save_state', { platform: channel.platform, targetId: target.id })
    }
    return { status: 'published', externalId: result.externalId, url: result.url }
  } catch (error) {
    return whenFailed(error, target, progress)
  }
}

/**
 * An `auth` refusal marks the channel, unless its token was replaced while we
 * were sending with the old one. Then the account is fine and we go again.
 */
async function checkSignIn(db: Db, channel: { id: string; displayName: string }, stored: string | null, error: unknown): Promise<unknown> {
  if (!(error instanceof PlatformError) || error.code !== 'auth') return error
  try {
    const flagged = await flagForReconnect(db, channel.id, stored, error.message)
    if (flagged || error.delivered === 'maybe') return error
    return new PlatformError('unavailable', `The sign-in for ${channel.displayName} was renewed while the post was being sent.`, { retryable: true })
  } catch (failure) {
    log('error', 'channel_not_flagged', { channelId: channel.id, error: describe(failure) })
    return error
  }
}

function whenPending(result: Extract<PublishResult, { kind: 'pending' }>, target: TargetRow, waitingSince: number, platform: string): Outcome {
  const now = Date.now()
  if (target.polls >= MAX_POLLS || now - waitingSince >= MAX_WAIT_MS) {
    if (result.maybeSent) {
      return { status: 'unknown', code: 'connection_lost', message: `${platform} has not said whether the post went out. It may be live, so check the account.` }
    }
    return {
      status: 'failed',
      code: 'media',
      message: `${platform} did not finish processing the media in ${inWords((now - waitingSince) / 1_000)}, so we stopped waiting. Nothing was posted. Retry, or use a smaller file.`,
    }
  }
  return {
    status: 'waiting',
    state: result.state,
    runAt: now + pollDelay(result.retryInSeconds, target.polls) * 1_000,
    announce: target.polls === 0 ? result.message : null,
  }
}

interface Progress {
  /** The last saved state, from an earlier run or from this one. */
  state: Record<string, unknown> | null
  /** Whether this run saved any. */
  saved: boolean
  adapter?: PlatformAdapter
}

function whenFailed(error: unknown, target: TargetRow, progress: Progress): Outcome {
  if (error instanceof PlatformError) {
    const { code, message: reason, retryAfterSeconds } = error
    const maybeSent = error.delivered === 'maybe'
    // Both at once means the adapter can look up this send on its next run, from what it saved.
    if (error.retryable && (!maybeSent || progress.state !== null)) return retryOrGiveUp(target, { code, reason, retryAfterSeconds, maybeSent })
    if (maybeSent) return { status: 'unknown', code, message: reason }
    if (isInDoubt(target)) return { status: 'unknown', code, message: `${reason} An earlier try may have gone through, so check the account.` }
    return { status: 'failed', code, message: reason }
  }
  // Our storage failing is not a crash: we know this run had not started to send unless it saved something.
  if (error instanceof StorageError && !progress.saved) return retryOrGiveUp(target, { code: 'internal', reason: error.message })

  log('error', 'publish_crashed', { targetId: target.id, saved: progress.saved, error: describe(error) })
  if (isInDoubt(target) || mayHaveSent(progress.adapter, progress.state)) {
    return { status: 'unknown', code: 'internal', message: 'Something broke on our side while the post was being sent. It may be live, so check the account.' }
  }
  return { status: 'failed', code: 'internal', message: 'Something broke on our side before the post was sent. Nothing was posted. Retry it.' }
}
