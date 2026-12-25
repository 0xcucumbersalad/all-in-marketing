import { z } from 'zod'
import { PlatformError } from './errors'

const CONSOLE = 'console.x.com'
const DEFAULT_DAILY_WAIT_SECONDS = 30 * 60

/**
 * X answers with RFC 7807 problems, and sometimes with a list of `errors` in
 * the older shape. https://docs.x.com/x-api/fundamentals/response-codes-and-errors
 */
const problemSchema = z.object({
  type: z.string().optional().catch(undefined),
  title: z.string().optional().catch(undefined),
  detail: z.string().optional().catch(undefined),
  limit_window: z.string().optional().catch(undefined),
  limit_scope: z.string().optional().catch(undefined),
  retry_after: z.number().optional().catch(undefined),
  errors: z
    .array(z.object({ message: z.string().optional().catch(undefined), detail: z.string().optional().catch(undefined) }))
    .optional()
    .catch(undefined),
})
type Problem = z.infer<typeof problemSchema>

export interface XErrorContext {
  /** What the request was for, which decides what an unfamiliar refusal means. */
  step: 'account' | 'media' | 'post'
  /** The media file involved, to name it in the message. */
  file?: string
  /** From the response headers, on 429. */
  retryAfterSeconds?: number
}

/** Turns a refusal (a 4xx, or a 200 that only holds `errors`) into words and a next step. */
export function xError(status: number, body: unknown, context: XErrorContext): PlatformError {
  const parsed = problemSchema.safeParse(body)
  const problem: Problem = parsed.success ? parsed.data : {}
  const reasons = [...(problem.errors ?? []).flatMap((e) => e.message ?? e.detail ?? []), problem.detail, problem.title].filter((s) => s !== undefined)
  const said = reasons.join(' ')
  const type = problem.type?.split('/').at(-1) ?? ''

  return (
    billingError(status, type, said) ??
    limitError(status, problem, said, context) ??
    accessError(status, type, said) ??
    contentError(said, context) ??
    fallback(status, reasons[0], context)
  )
}

function billingError(status: number, type: string, said: string): PlatformError | null {
  if (type === 'spend-cap-reached' || /spend(ing)? ?(cap|limit)/i.test(said)) {
    return new PlatformError('billing', `X API spending reached the cap set for this billing cycle. Raise the cap at ${CONSOLE} or wait for the next cycle, then retry.`)
  }
  if (type === 'usage-capped') {
    return new PlatformError('billing', `This app used up its monthly X API allowance. Check the plan at ${CONSOLE} or wait for the next month, then retry.`)
  }
  if (status === 402 || type === 'credits-depleted') {
    return new PlatformError('billing', `The prepaid X API credits ran out. Add credits at ${CONSOLE}, then retry.`)
  }
  return null
}

function limitError(status: number, problem: Problem, said: string, context: XErrorContext): PlatformError | null {
  const perDay = problem.limit_window === '24h' || /daily|per day|24.?hours?/i.test(said)
  if (status !== 429 && !(perDay && /limit/i.test(said))) return null

  const wait = problem.retry_after ?? context.retryAfterSeconds
  if (!perDay) {
    const pause = wait ? `Wait ${duration(wait)}, then retry.` : 'Wait a few minutes, then retry.'
    return new PlatformError('rate_limited', `X is limiting how often this app can post. ${pause}`, { retryable: true, retryAfterSeconds: wait })
  }

  const who = problem.limit_scope === 'app' ? 'This app' : 'This account'
  const what = context.step === 'media' ? 'uploads' : 'posts'
  const until = wait ? `Retry in about ${duration(wait)}.` : 'X frees up room during the day, so retry later.'
  return new PlatformError('rate_limited', `${who} reached X's daily limit for ${what}. ${until}`, {
    retryable: true,
    retryAfterSeconds: wait ?? DEFAULT_DAILY_WAIT_SECONDS,
  })
}

function accessError(status: number, type: string, said: string): PlatformError | null {
  // Reconnecting fixes none of these first three.
  if (type === 'user-suspended' || type === 'user-deactivated' || /account is (temporarily )?(suspended|locked)|temporarily locked/i.test(said)) {
    return new PlatformError('rejected', 'X has locked or suspended this account. Sign in at x.com to see what X asks for, then retry.')
  }
  if (/client ip not allowed/i.test(said)) {
    return new PlatformError('internal', `The X developer account only accepts listed IP addresses, and this app does not have a fixed one. Turn off the IP allowlist at ${CONSOLE}, then retry.`)
  }
  if (type === 'client-forbidden' || type === 'unsupported-authentication') {
    return new PlatformError('internal', `X has not given this app access to posting. Check the app's access at ${CONSOLE}, then retry.`)
  }
  if (type === 'missing-scopes' || /oauth\d? app permissions/i.test(said)) {
    return new PlatformError('auth', 'This account was connected without permission to post. Reconnect it and approve everything X lists, then retry.')
  }
  if (status === 401) {
    return new PlatformError('auth', 'X no longer accepts the sign-in for this account. Reconnect it, then retry.')
  }
  return null
}

function contentError(said: string, { step }: XErrorContext): PlatformError | null {
  const video = /video longer than (\d+) (minute|second|hour)s?/i.exec(said)
  if (video) {
    return new PlatformError('media', `The video is too long. X lets this account post videos of up to ${video[1]} ${video[2]!.toLowerCase()}s. Trim it, or get X Premium for the account, then retry.`)
  }
  if (/duplicate/i.test(said)) {
    return new PlatformError('duplicate', 'X refused this as a duplicate of a recent post from this account. Check whether it is already live. If not, change the text, then retry.')
  }
  if (/too long|a bit shorter|longer than \d+ characters/i.test(said)) {
    return new PlatformError('rejected', 'X says the text is too long for this account. Shorten it to 280 characters, counting each link as 23, then retry.')
  }
  if (step === 'post' && /media.{0,20}(invalid|not found|expired)|invalid.{0,20}media/i.test(said)) {
    return new PlatformError('media', 'X could not use the uploaded media. Retry to upload it again.', { retryable: true })
  }
  return null
}

function fallback(status: number, reason: string | undefined, { step, file }: XErrorContext): PlatformError {
  const quoted = reason ? `X said: "${reason.slice(0, 300)}"` : `X gave no reason (${status}).`
  if (step === 'media') {
    // An upload X has forgotten starts over on the next attempt.
    if (status === 404) return new PlatformError('media', `X lost the upload of ${file}. Retry to upload it again.`, { retryable: true })
    return new PlatformError('media', `X did not accept ${file}. ${quoted} Replace the file, then retry.`)
  }
  if (step === 'account') return new PlatformError('rejected', `X did not share this account's profile. ${quoted} Try connecting it again.`)
  if (status === 403) {
    return new PlatformError('rejected', `X did not permit this post. ${quoted} Open x.com with this account to look for a warning or a limit, then change the post or retry.`)
  }
  return new PlatformError('rejected', `X refused this post. ${quoted} Change the post, then retry.`)
}

function duration(seconds: number): string {
  const minutes = Math.ceil(seconds / 60)
  if (minutes < 90) return `${minutes} minute${minutes === 1 ? '' : 's'}`
  return `${Math.round(minutes / 60)} hours`
}
