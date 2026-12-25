import { describe } from '../lib/http'
import type { Fetcher } from './types'

export type PlatformErrorCode =
  /** The token is expired, revoked or lacks a permission. The channel needs reconnecting. */
  | 'auth'
  | 'rate_limited'
  /** The platform refused this content. Sending it again unchanged will not help. */
  | 'rejected'
  | 'duplicate'
  | 'media'
  /** Prepaid credits or a spending cap ran out. */
  | 'billing'
  | 'unavailable'
  | 'connection_lost'
  | 'internal'

export interface PlatformErrorOptions {
  /** Whether trying again later, unchanged, could work. */
  retryable?: boolean
  /**
   * `maybe` when the request that makes the post public was sent and no clear
   * answer came back. Such a target is never resent automatically.
   */
  delivered?: 'no' | 'maybe'
  retryAfterSeconds?: number
}

/** `message` is shown to the person: say what the platform said and what to do about it. */
export class PlatformError extends Error {
  readonly retryable: boolean
  readonly delivered: 'no' | 'maybe'
  readonly retryAfterSeconds: number | undefined

  constructor(
    readonly code: PlatformErrorCode,
    message: string,
    options: PlatformErrorOptions = {},
  ) {
    super(message)
    this.name = 'PlatformError'
    this.retryable = options.retryable ?? false
    this.delivered = options.delivered ?? 'no'
    this.retryAfterSeconds = options.retryAfterSeconds
  }
}

interface CallOptions {
  /** Name used in messages, such as "Bluesky". */
  platform: string
  /**
   * True only for the one request that makes the post public. A timeout or a
   * server error on it means the post may be live, so it becomes `maybe`.
   */
  publishes?: boolean
  timeoutMs?: number
}

/**
 * fetch with a timeout, turning network failures, 429 and 5xx into
 * PlatformError. Every other response is returned for the adapter to read,
 * including 4xx, whose bodies are different on each platform.
 */
export async function callPlatform(
  fetcher: Fetcher,
  url: string | URL,
  init: RequestInit,
  { platform, publishes = false, timeoutMs = 30_000 }: CallOptions,
): Promise<Response> {
  let response: Response
  try {
    // Credentials travel in these requests, so never follow one to another host.
    response = await fetcher(url, { redirect: 'manual', ...init, signal: AbortSignal.timeout(timeoutMs) })
  } catch (error) {
    throw publishes
      ? new PlatformError('connection_lost', `The connection to ${platform} dropped while the post was being sent. It may be live. (${describe(error)})`, { delivered: 'maybe' })
      : new PlatformError('unavailable', `${platform} could not be reached. (${describe(error)})`, { retryable: true })
  }

  if (response.status === 429) {
    throw new PlatformError('rate_limited', `${platform} is limiting how often we can post.`, {
      retryable: true,
      retryAfterSeconds: retryAfter(response.headers),
    })
  }
  // 408 too: it says the answer took too long, not that nothing happened.
  if (response.status >= 500 || response.status === 408) {
    throw publishes
      ? new PlatformError('connection_lost', `${platform} answered with an error (${response.status}) while the post was being sent. It may be live.`, { delivered: 'maybe' })
      : new PlatformError('unavailable', `${platform} is having trouble (${response.status}).`, { retryable: true })
  }
  return response
}

function retryAfter(headers: Headers): number | undefined {
  const seconds = Number(headers.get('retry-after'))
  if (Number.isFinite(seconds) && seconds > 0) return seconds
  const reset = Number(headers.get('x-rate-limit-reset') ?? headers.get('ratelimit-reset'))
  if (Number.isFinite(reset) && reset > 0) return Math.max(1, Math.ceil(reset - Date.now() / 1000))
  return undefined
}
