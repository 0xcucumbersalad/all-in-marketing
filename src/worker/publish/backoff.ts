import type { PlatformErrorCode } from '../platforms/errors'
import type { Outcome, TargetRow } from './claim'

export const MAX_ATTEMPTS = 5
export const MAX_POLLS = 60
export const MAX_WAIT_MS = 60 * 60_000
/** The longest a queue message can be delayed. */
export const MAX_DELAY_SECONDS = 86_400

/** Seconds until the next attempt: about 1, 4, 16, then 64 minutes, or later when the platform asks for it. */
export function retryDelay(attempts: number, retryAfterSeconds = 0, random = Math.random()): number {
  const seconds = Math.max(60 * 4 ** (attempts - 1), retryAfterSeconds)
  // Up to a quarter longer, so jobs that failed together do not all come back together.
  return Math.min(Math.ceil(seconds * (1 + random / 4)), MAX_DELAY_SECONDS)
}

/** Seconds until we look again. Follows the platform's advice at first, then slows down so that 60 polls last about an hour. */
export function pollDelay(retryInSeconds: number, polls: number): number {
  return Math.min(Math.max(1, Math.ceil(retryInSeconds), polls * 2), MAX_DELAY_SECONDS)
}

export function inWords(seconds: number): string {
  const minutes = Math.round(seconds / 60)
  if (minutes < 2) return 'about a minute'
  if (minutes < 90) return `about ${minutes} minutes`
  return `about ${Math.round(minutes / 60)} hours`
}

/**
 * Whether an earlier attempt may have gone out. Such a target is only sent
 * again by an adapter that can look up the first send, and it stays in doubt,
 * whatever goes wrong next, until the adapter has an answer. `connection_lost`
 * on a target that is queued again is the record of it.
 */
export const isInDoubt = (target: Pick<TargetRow, 'state' | 'errorCode'>) => target.state !== null && target.errorCode === IN_DOUBT

const IN_DOUBT: PlatformErrorCode = 'connection_lost'

interface Retry {
  code: PlatformErrorCode
  reason: string
  retryAfterSeconds?: number
  /** This attempt may have gone out. */
  maybeSent?: boolean
}

/** What to do about a failure that may pass. */
export function retryOrGiveUp(target: Pick<TargetRow, 'attempts' | 'state' | 'errorCode'>, { code, reason, retryAfterSeconds, maybeSent = false }: Retry): Outcome {
  const inDoubt = maybeSent || isInDoubt(target)
  if (target.attempts >= MAX_ATTEMPTS) {
    return inDoubt
      ? { status: 'unknown', code: IN_DOUBT, message: `${reason} We tried ${target.attempts} times and could not find out whether the post is live, so check the account.` }
      : { status: 'failed', code, message: `${reason} We tried ${target.attempts} times and stopped. Nothing was posted.` }
  }
  const seconds = retryDelay(target.attempts, retryAfterSeconds)
  return {
    status: 'queued',
    code: inDoubt ? IN_DOUBT : code,
    message: reason,
    runAt: Date.now() + seconds * 1_000,
    announce: `${reason} ${inDoubt ? 'Checking again' : 'Trying again'} in ${inWords(seconds)}.`,
  }
}
