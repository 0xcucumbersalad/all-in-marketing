import { describe, expect, it } from 'vitest'
import { x } from '../src/worker/platforms/x'
import { fakeJob, fakeMedia, fakeX, json } from './x-fake'

const problem = (name: string) => `https://api.x.com/2/problems/${name}`
const generic = (status: number, title: string, detail: string) => ({ type: 'about:blank', title, detail, status })

const refusal = async (status: number, body: unknown, headers?: Record<string, string>) => {
  const api = fakeX({ 'POST /2/tweets': json(body, status, headers) })
  return x.publish(fakeJob({ fetch: api.fetch }).job).then(
    () => { throw new Error('Expected a refusal.') },
    (error: unknown) => error,
  )
}

describe('what X refuses', () => {
  it.each([
    ['an expired or revoked token', 401, generic(401, 'Unauthorized', 'Unauthorized'), 'auth', false, /Reconnect/],
    ['missing scopes', 403, { type: problem('missing-scopes'), title: 'Missing OAuth2 Scopes', detail: 'x', missing_scopes: ['tweet.write'] }, 'auth', false, /approve everything/],
    ['duplicate content', 403, generic(403, 'Forbidden', 'You are not allowed to create a Tweet with duplicate content.'), 'duplicate', false, /already live.*change the text/],
    ['a post that is not permitted', 403, generic(403, 'Forbidden', 'You are not permitted to perform this action.'), 'rejected', false, /not permitted to perform this action.*x\.com/],
    ['empty credits', 402, { type: problem('credits-depleted'), title: 'Payment Required', detail: 'Credits depleted', billing_url: 'https://console.x.com' }, 'billing', false, /Add credits at console\.x\.com/],
    ['the spend cap', 403, { type: problem('spend-cap-reached'), title: 'Spend Cap Reached', detail: 'x' }, 'billing', false, /Raise the cap/],
    ['the monthly cap, sent as 429', 429, { type: problem('usage-capped'), title: 'Usage Capped', detail: 'x', used: 10, cap: 10 }, 'billing', false, /monthly/],
    ['text that is too long', 403, generic(403, 'Forbidden', 'Your Tweet text is too long.'), 'rejected', false, /Shorten it/],
    ['a video over the account limit', 403, generic(403, 'Forbidden', 'This user is not allowed to post a video longer than 20 minutes.'), 'media', false, /up to 20 minutes.*Trim it/],
    ['the daily limit without a wait', 403, generic(403, 'Forbidden', 'User is over daily status update limit.'), 'rate_limited', true, /daily limit for posts/],
    ['a suspended account', 403, { type: problem('user-suspended'), title: 'User Suspended', detail: 'x' }, 'rejected', false, /Sign in at x\.com/],
    ['an IP allowlist', 403, { type: problem('not-authorized-for-resource'), title: 'x', detail: 'client IP not allowed: 1.2.3.4' }, 'internal', false, /allowlist/],
    ['an app without access', 403, { type: problem('client-forbidden'), title: 'Client Forbidden', detail: 'x', reason: 'client-not-enrolled' }, 'internal', false, /console\.x\.com/],
    ['uploads it no longer has', 400, { type: problem('invalid-request'), title: 'Invalid Request', detail: 'One or more parameters to your request was invalid.', errors: [{ message: 'Your media IDs are invalid.' }] }, 'media', true, /upload it again/],
    ['anything else, in its own words', 400, { type: problem('invalid-request'), title: 'Invalid Request', detail: 'x', errors: [{ message: 'text is odd' }] }, 'rejected', false, /X said: "text is odd"/],
    ['a page instead of JSON', 400, undefined, 'rejected', false, /no reason \(400\)/],
  ])('%s', async (_name, status, body, code, retryable, message) => {
    expect(await refusal(status, body ?? null)).toMatchObject({ code, retryable, delivered: 'no', message: expect.stringMatching(message) })
  })

  it('tells a daily limit from a short pause, and passes on how long to wait', async () => {
    const daily = { ...generic(429, 'Too Many Requests', 'Rate limit exceeded'), limit_scope: 'user', limit_window: '24h', retry_after: 7200 }
    expect(await refusal(429, daily, { 'retry-after': '7200' })).toMatchObject({
      code: 'rate_limited',
      retryAfterSeconds: 7200,
      message: "This account reached X's daily limit for posts. Retry in about 2 hours.",
    })
    const short = { ...generic(429, 'Too Many Requests', 'Rate limit exceeded'), limit_scope: 'app', limit_window: '15m' }
    expect(await refusal(429, short, { 'retry-after': '40' })).toMatchObject({ code: 'rate_limited', retryable: true, retryAfterSeconds: 40, message: expect.stringContaining('Wait 1 minute') })
  })

  it('names the file when X refuses an upload, and does not suggest sending it again', async () => {
    const api = fakeX({ 'POST /2/media/upload/initialize': json(generic(400, 'Bad Request', 'Invalid media: unsupported color space.'), 400) })
    await expect(x.publish(fakeJob({ fetch: api.fetch, media: [fakeMedia().media] }).job)).rejects.toMatchObject({
      code: 'media',
      retryable: false,
      message: 'X did not accept ride.jpg. X said: "Invalid media: unsupported color space." Replace the file, then retry.',
    })
  })
})
