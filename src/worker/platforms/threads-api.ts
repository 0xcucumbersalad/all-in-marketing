import { z } from 'zod'
import { callPlatform, PlatformError } from './errors'
import type { Fetcher } from './types'

// What the Threads adapter and the Threads sign-in share.
// https://developers.facebook.com/documentation/threads

export const THREADS_GRAPH = 'https://graph.threads.com'

/** What is stored, encrypted, for a Threads account. */
export interface ThreadsCredentials {
  accessToken: string
}

export const bearer = (accessToken: string) => ({ Authorization: `Bearer ${accessToken}` })

interface CallOptions {
  /** True only for `threads_publish`, the request that makes the post public. */
  publishes?: boolean
  timeoutMs?: number
}

/** Calls Threads and reads the answer with `schema`. Every failure becomes a PlatformError. */
export async function callThreads<S extends z.ZodType>(
  fetcher: Fetcher,
  url: string | URL,
  init: RequestInit,
  schema: S,
  { publishes = false, timeoutMs }: CallOptions = {},
): Promise<z.output<S>> {
  const response = await callPlatform(fetcher, url, init, { platform: 'Threads', publishes, timeoutMs })
  const body: unknown = await response.json().catch(() => null)
  if (!response.ok) throw refusal(body, response.status, publishes)
  const parsed = schema.safeParse(body)
  if (parsed.success) return parsed.data
  throw publishes
    ? new PlatformError('connection_lost', 'Threads accepted the post but its answer could not be read. It is probably live.', { delivered: 'maybe' })
    : new PlatformError('unavailable', 'Threads sent an answer that could not be read.', { retryable: true })
}

const longLivedToken = z.object({ access_token: z.string().min(1), expires_in: z.number().positive() })

/** Both ways to get a 60-day token, from a one-hour one or from an older 60-day one, answer the same. */
export async function requestLongLivedToken(fetcher: Fetcher, path: string, params: Record<string, string>) {
  // Calls to these two endpoints are documented only with the token in the query string.
  const url = `${THREADS_GRAPH}/${path}?${new URLSearchParams(params)}`
  const token = await callThreads(fetcher, url, {}, longLivedToken)
  return { credentials: { accessToken: token.access_token }, tokenExpiresAt: Date.now() + token.expires_in * 1000 }
}

const graphError = z.object({
  error: z.object({
    code: z.number().optional(),
    message: z.string().optional(),
    is_transient: z.boolean().optional(),
    error_user_msg: z.string().optional(),
  }),
})
/** Trading in a sign-in code fails with a shape of its own. */
const signInError = z.object({ error_type: z.string(), error_message: z.string() })

// https://developers.facebook.com/docs/graph-api/guides/error-handling/
const PASSING = new Set([-2, -1, 1, 2])
const TOO_MANY_CALLS = new Set([4, 17, 32, 341, 613])
const SIGNED_OUT = new Set([102, 190])
const isPermission = (code: number) => code === 3 || code === 10 || (code >= 200 && code <= 299)
// Threads does not list its own codes. These are Instagram's, whose publishing API works the same way:
// https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/error-codes
const DAILY_LIMIT = 9
const NOT_FOUND_YET = 24
const BAD_MEDIA = new Set([352, 9004, 36000, 36001, 36003])

export const dailyLimitError = (limit = 250) =>
  new PlatformError('rate_limited', `Threads allows ${limit} posts in 24 hours and this account has reached that. Post again when the older ones are a day old.`, {
    retryable: true,
    retryAfterSeconds: 3600,
  })

/** Turns a 4xx answer into what went wrong and what to do about it. */
function refusal(body: unknown, status: number, publishes: boolean): PlatformError {
  const signIn = signInError.safeParse(body)
  if (signIn.success) return new PlatformError('auth', `Threads did not accept the sign-in. ${sentence(signIn.data.error_message)} Start again from Accounts.`)

  // Documented by name only, without saying which field or number it comes with.
  if (JSON.stringify(body).includes('LINK_LIMIT_EXCEEDED')) {
    return new PlatformError('rejected', 'Threads allows 5 different links in a post. Remove some, then retry.')
  }

  const { code = 0, message, is_transient, error_user_msg } = graphError.safeParse(body).data?.error ?? {}
  const said = sentence(error_user_msg || message || `It answered with status ${status}`)

  if (SIGNED_OUT.has(code) || status === 401) {
    return new PlatformError('auth', 'Threads no longer accepts this sign-in. Reconnect the account, then retry.')
  }
  if (isPermission(code)) {
    return new PlatformError('auth', `Threads says this account has not allowed that. ${said} Reconnect it and allow every permission.`)
  }
  if (TOO_MANY_CALLS.has(code)) {
    return new PlatformError('rate_limited', 'Threads is limiting how often we can post.', { retryable: true, retryAfterSeconds: 900 })
  }
  if (code === DAILY_LIMIT) return dailyLimitError()
  if (code === NOT_FOUND_YET) {
    return new PlatformError('unavailable', `Threads cannot find what it was given to post. ${said}`, { retryable: true, retryAfterSeconds: 60 })
  }
  if (PASSING.has(code) || is_transient) {
    return publishes
      ? new PlatformError('connection_lost', `Threads had a problem while the post was being sent. ${said} It may be live.`, { delivered: 'maybe' })
      : new PlatformError('unavailable', `Threads is having trouble. ${said}`, { retryable: true })
  }
  if (code === 506) return new PlatformError('duplicate', 'Threads refused this because it is the same as your last post. Change the text, then retry.')
  return new PlatformError(BAD_MEDIA.has(code) ? 'media' : 'rejected', `Threads refused this. ${said} Fix that, then retry.`)
}

/** Meta's own words, ending in a full stop, and without any token they might quote back. */
function sentence(text: string): string {
  const clean = text.replace(/\b(?!THREADS_)TH[\w-]{20,}/g, '[token]').trim().slice(0, 300)
  return /[.!?]$/.test(clean) ? clean : `${clean}.`
}
