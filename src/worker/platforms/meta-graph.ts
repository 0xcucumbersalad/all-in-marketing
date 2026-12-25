import { createHmac } from 'node:crypto'
import { log } from '../lib/http'
import { callPlatform, PlatformError, type PlatformErrorCode, type PlatformErrorOptions } from './errors'
import type { Fetcher } from './types'

// The Graph API client behind Facebook Pages, Instagram and the Meta sign-in.

/** Released 4 November 2026. Meta keeps a version for about two years: https://developers.facebook.com/docs/graph-api/changelog/ */
export const GRAPH_VERSION = 'v27.0'
const GRAPH_URL = `https://graph.facebook.com/${GRAPH_VERSION}/`

/** Objects and arrays are sent as JSON, the way Graph reads nested parameters. `undefined` is left out. */
export type GraphParams = Record<string, string | number | boolean | object | undefined>

export interface GraphRequestOptions {
  /** True only for the one request that makes a post public. See `callPlatform`. */
  publishes?: boolean
  timeoutMs?: number
}

export interface GraphClient {
  get<T>(path: string, params?: GraphParams, options?: Pick<GraphRequestOptions, 'timeoutMs'>): Promise<T>
  post<T>(path: string, params?: GraphParams, options?: GraphRequestOptions): Promise<T>
  /** Every item of a list, following paging to the end. */
  list<T>(path: string, params?: GraphParams): Promise<T[]>
}

interface ClientInput {
  env: Pick<Env, 'META_APP_ID' | 'META_APP_SECRET'>
  fetch: Fetcher
  /** Name used in messages: "Facebook" or "Instagram". */
  platform: string
}

/** Calls Graph as the owner of `token`, which can be a user token or a Page token. */
export function graphClient({ env, fetch, platform, token }: ClientInput & { token: string }): GraphClient {
  const headers = { Authorization: `Bearer ${token}` }
  const proof = { appsecret_proof: createHmac('sha256', env.META_APP_SECRET).update(token).digest('hex') }

  const get: GraphClient['get'] = (path, params, options) =>
    send({ fetch, platform, token }, `${path}?${encode({ ...params, ...proof })}`, { headers }, options)

  return {
    get,
    post: (path, params, options) =>
      send({ fetch, platform, token }, path, { method: 'POST', headers, body: encode({ ...params, ...proof }) }, options),
    async list<T>(path: string, params?: GraphParams) {
      const items: T[] = []
      let after: string | undefined
      for (;;) {
        const page = await get<{ data?: T[]; paging?: { next?: string } }>(path, { limit: 100, ...params, after })
        items.push(...(page.data ?? []))
        // `next` is a whole URL with the token in it, so only its cursor is used. A page can be empty and still have a next one.
        const cursor = page.paging?.next && new URL(page.paging.next).searchParams.get('after')
        if (!cursor || cursor === after) return items
        after = cursor
      }
    },
  }
}

export interface TokenResponse {
  access_token: string
  /** Seconds. Missing when the token does not expire. */
  expires_in?: number
}

/** Calls the token endpoint. The app secret, the code and the token go in the body, so they stay out of URLs. */
export const requestToken = ({ env, fetch, platform }: ClientInput, params: GraphParams): Promise<TokenResponse> =>
  send({ fetch, platform }, 'oauth/access_token', {
    method: 'POST',
    body: encode({ client_id: env.META_APP_ID, client_secret: env.META_APP_SECRET, ...params }),
  })

/** Meta downloads media itself, so a local copy of the app cannot send any. */
export function requirePublicUrl(env: Pick<Env, 'PUBLIC_URL'>, platform: string): void {
  const url = URL.canParse(env.PUBLIC_URL) ? new URL(env.PUBLIC_URL) : null
  const isLocal = !url || /^(localhost|.+\.localhost|127\..+|0\.0\.0\.0|\[::1\])$/.test(url.hostname)
  if (url?.protocol === 'https:' && !isLocal) return
  throw new PlatformError(
    'media',
    `${platform} downloads images and videos from the internet, and this copy of the app is not reachable there (PUBLIC_URL is ${env.PUBLIC_URL || 'not set'}). Send this post from the deployed app.`,
  )
}

function encode(params: GraphParams): URLSearchParams {
  const out = new URLSearchParams()
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined) out.set(name, typeof value === 'object' ? JSON.stringify(value) : String(value))
  }
  return out
}

interface SendContext {
  fetch: Fetcher
  platform: string
  token?: string
}

async function send<T>(
  { fetch, platform, token }: SendContext,
  path: string,
  init: RequestInit,
  { publishes = false, timeoutMs }: GraphRequestOptions = {},
): Promise<T> {
  let latest: Response | undefined
  const recording: Fetcher = async (input, options) => (latest = await fetch(input, options))
  let response: Response
  let fallback: unknown
  try {
    response = await callPlatform(recording, GRAPH_URL + path, init, { platform, publishes, timeoutMs })
  } catch (error) {
    // For a 429, Meta's body and headers say which limit it was and when it lifts.
    if (latest?.status !== 429) throw error
    response = latest
    fallback = error
  }

  let body: { error?: GraphErrorBody } | null = null
  try {
    body = await response.json()
  } catch {
    // Handled below: an answer that cannot be read is no answer.
  }
  if (body?.error) throw toPlatformError(body.error, { platform, publishes, token, headers: response.headers })
  if (response.ok && body && typeof body === 'object') return body as T
  throw fallback ?? unclearAnswer(platform, publishes)
}

const unclearAnswer = (platform: string, publishes: boolean) =>
  publishes
    ? new PlatformError('connection_lost', `${platform} gave no clear answer while the post was being sent. It may be live.`, { delivered: 'maybe' })
    : new PlatformError('unavailable', `${platform} sent an answer we could not read.`, { retryable: true })

// ------------------------------------------------------------------ errors

/** https://developers.facebook.com/docs/graph-api/guides/error-handling/ */
export interface GraphErrorBody {
  message?: string
  code?: number
  error_subcode?: number
  error_user_msg?: string
  is_transient?: boolean
  fbtrace_id?: string
}

/** Keeps Meta's own codes, for callers that need to tell two refusals apart. */
export class GraphError extends PlatformError {
  constructor(
    code: PlatformErrorCode,
    message: string,
    options: PlatformErrorOptions,
    readonly graphCode: number | undefined,
    readonly subcode: number | undefined,
  ) {
    super(code, message, options)
    this.name = 'GraphError'
  }
}

/** Instagram's own subcodes: https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/error-codes */
export const IG = {
  serverError: 2207001,
  downloadTimeout: 2207003,
  imageTooLarge: 2207004,
  imageFormat: 2207005,
  mediaNotFound: 2207006,
  containerGone: 2207008,
  imageRatio: 2207009,
  mediaExpired: 2207020,
  videoFormat: 2207026,
  notReady: 2207027,
  createFailed: 2207032,
  quotaUsedUp: 2207042,
  accountRestricted: 2207050,
  suspectedSpam: 2207051,
  downloadFailed: 2207052,
  uploadFailed: 2207053,
} as const

const oneOf = (...codes: number[]) => (code: number) => codes.includes(code)

// 4, 17, 32 and 613 are the platform limits, 341 the app's, and 80000 up the Business Use Case ones.
const isRateLimit = (code: number) => oneOf(4, 17, 32, 341, 613)(code) || (code >= 80_000 && code <= 80_014)
const isMissingPermission = (code: number) => code === 3 || code === 10 || (code >= 200 && code <= 299)
const isBadMedia = oneOf(324, 352, 382, 6000, 36_000, 36_001, 36_003)
const isBadMediaSubcode = oneOf(IG.imageTooLarge, IG.imageFormat, IG.imageRatio, IG.videoFormat)
const isDownloadFailure = oneOf(389, 9004)
/** Nothing was published, and Meta's advice is to try again with the same or a new container. */
const isTemporarySubcode = oneOf(IG.mediaNotFound, IG.containerGone, IG.mediaExpired, IG.notReady, IG.createFailed, IG.uploadFailed)

interface ErrorContext {
  platform: string
  publishes?: boolean
  /** Removed from Meta's text, which can quote it back. */
  token?: string
  headers?: Headers
}

export function toPlatformError(error: GraphErrorBody, { platform, publishes = false, token, headers }: ErrorContext): GraphError {
  const code = error.code ?? 0
  const subcode = error.error_subcode ?? 0
  const detail = toSentence(error.error_user_msg || error.message, token)
  const build = (kind: PlatformErrorCode, message: string, options: PlatformErrorOptions = {}) =>
    new GraphError(kind, message, options, error.code, error.error_subcode)
  log('warn', 'graph_error', { platform, code, subcode, trace: error.fbtrace_id })

  if (code === 190 || code === 102) return build('auth', signInProblem(subcode))
  // Instagram reports suspected spam under the rate limit code, but waiting and resending makes it worse.
  if (code === 368 || subcode === IG.suspectedSpam) {
    return build('rejected', `${platform} has temporarily blocked this account from posting: ${detail} Open ${platform} to see why, and retry once the block is lifted.`)
  }
  if (subcode === IG.accountRestricted) {
    return build('rejected', 'Instagram has restricted this account. Open the Instagram app, finish what it asks for, then retry.')
  }
  if (subcode === IG.quotaUsedUp) {
    return build('rate_limited', 'This account has used up the posts Instagram allows through apps in 24 hours.', { retryable: true, retryAfterSeconds: 3600 })
  }
  if (isRateLimit(code)) {
    const seconds = headers && secondsUntilAccess(headers)
    const wait = seconds ? ` Posting opens again in about ${Math.ceil(seconds / 60)} minutes.` : ''
    return build('rate_limited', `${platform} is limiting how often this app can post.${wait}`, { retryable: true, retryAfterSeconds: seconds })
  }
  if (isMissingPermission(code)) {
    return build('auth', `${platform} says a permission is missing: ${detail} Reconnect the account and leave every permission switched on.`)
  }
  if (code === 506) {
    return build('duplicate', `${platform} refused this post because it repeats the one before it. Change the text, then retry.`)
  }
  if (isDownloadFailure(code) || subcode === IG.downloadFailed) {
    return build('media', `${platform} could not download the media from this app. Check that PUBLIC_URL is the address of the deployed app, then retry.`)
  }
  if (subcode === IG.downloadTimeout) {
    return build('media', `${platform} took too long to download the media.`, { retryable: true })
  }
  if (isBadMedia(code) || isBadMediaSubcode(subcode)) {
    return build('media', `${platform} could not use the media: ${detail} Replace the file, then retry.`)
  }
  if (code === 6001) return build('media', `${platform} had a problem receiving the video.`, { retryable: true })
  if (code === 1_609_005) {
    return build('rejected', `${platform} could not open the link in this post. Check that it works for everyone, then retry.`)
  }
  if (isTemporarySubcode(subcode)) {
    return build('unavailable', `${platform} was not ready to publish this post: ${detail}`, { retryable: true, retryAfterSeconds: 60 })
  }
  if (oneOf(1, 2, -1)(code) || subcode === IG.serverError || error.is_transient) {
    return publishes
      ? build('connection_lost', `${platform} had an error while the post was being sent. It may be live. (${detail})`, { delivered: 'maybe' })
      : build('unavailable', `${platform} is having trouble: ${detail}`, { retryable: true })
  }
  return build('rejected', `${platform} refused the request: ${detail}`)
}

/** Meta's own text is not shown for these: it can quote the token. */
function signInProblem(subcode: number): string {
  switch (subcode) {
    case 458:
      return "This app's access was removed on Facebook. Reconnect the account."
    case 459:
    case 464:
      return 'Facebook needs you to confirm something first. Sign in at facebook.com, follow the steps there, then reconnect the account.'
    case 460:
      return 'The Facebook password was changed, which ended this connection. Reconnect the account.'
    case 492:
      return 'The person who connected this account no longer has a role on the Page. Get access to the Page again, then reconnect the account.'
    default:
      return 'The Facebook sign-in for this account has expired or was revoked. Reconnect the account.'
  }
}

function toSentence(text: string | undefined, token: string | undefined): string {
  let out = (text ?? '').replace(/^\(#-?\d+\)\s*/, '').trim()
  if (token) out = out.replaceAll(token, '[token]')
  if (!out) return 'No reason was given.'
  return /[.!?]$/.test(out) ? out : `${out}.`
}

/** https://developers.facebook.com/docs/graph-api/overview/rate-limiting/ */
function secondsUntilAccess(headers: Headers): number | undefined {
  try {
    const usage: Record<string, { estimated_time_to_regain_access?: number }[]> = JSON.parse(headers.get('x-business-use-case-usage') ?? '{}')
    const minutes = Object.values(usage).flatMap((entries) => entries.map((entry) => entry.estimated_time_to_regain_access ?? 0))
    const longest = Math.max(0, ...minutes)
    if (longest > 0) return longest * 60
  } catch {
    // Only a hint. Without it the queue uses its own delay.
  }
  return Number(headers.get('retry-after')) || undefined
}
