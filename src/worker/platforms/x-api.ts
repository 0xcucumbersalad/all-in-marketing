import { Buffer } from 'node:buffer'
import { z } from 'zod'
import { callPlatform, PlatformError } from './errors'
import type { Fetcher } from './types'
import { xError, type XErrorContext } from './x-errors'

const API = 'https://api.x.com'

export interface XCredentials {
  accessToken: string
  /** Works once: each refresh returns the next one. */
  refreshToken: string
}

interface RequestOptions<S extends z.ZodType> extends Pick<XErrorContext, 'step' | 'file'> {
  fetch: Fetcher
  accessToken: string
  method: 'GET' | 'POST'
  path: string
  /** Sent as JSON, unless it is a form. */
  body?: FormData | object
  schema: S
  /** Only for the request that creates the post. */
  publishes?: boolean
  timeoutMs?: number
}

/** Calls the API as the connected account and returns the parsed answer, or throws PlatformError. */
export async function requestX<S extends z.ZodType>(options: RequestOptions<S>): Promise<z.output<S>> {
  const { accessToken, method, path, body, schema, step, file, publishes = false, timeoutMs } = options
  const headers = new Headers({ authorization: `Bearer ${accessToken}` })
  if (body && !(body instanceof FormData)) headers.set('content-type', 'application/json')
  const init = { method, headers, body: body instanceof FormData ? body : body && JSON.stringify(body) }

  const { status, ok, answer, retryAfterSeconds } = await send(options.fetch, `${API}${path}`, init, { publishes, timeoutMs })
  if (ok) {
    const parsed = schema.safeParse(answer)
    if (parsed.success) return parsed.data
  }
  // Only a refusal proves that nothing was posted. Anything else might be live.
  if (publishes && (status < 400 || status === 408)) {
    throw new PlatformError('connection_lost', `X's answer was cut short or unreadable (${status}) while the post was being sent. It may be live.`, { delivered: 'maybe' })
  }
  if (ok && !hasErrors(answer)) throw new PlatformError('unavailable', 'X sent an answer that could not be read.', { retryable: true })
  throw xError(status, answer, { step, file, retryAfterSeconds })
}

const tokenSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().positive().default(7200),
})
const tokenErrorSchema = z.object({ error: z.string().optional(), error_description: z.string().optional() })

/** Asks the token endpoint. `refused` is what to say when X turns down the code or refresh token itself. */
export async function requestTokens(env: Env, fetcher: Fetcher, params: Record<string, string>, refused: string) {
  const { status, ok, answer, retryAfterSeconds } = await send(fetcher, `${API}/2/oauth2/token`, {
    method: 'POST',
    headers: {
      authorization: `Basic ${Buffer.from(`${env.X_CLIENT_ID}:${env.X_CLIENT_SECRET}`).toString('base64')}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(params).toString(),
  })

  if (ok) {
    const tokens = tokenSchema.safeParse(answer)
    if (!tokens.success) throw new PlatformError('unavailable', 'X sent an answer that could not be read.', { retryable: true })
    const { access_token: accessToken, refresh_token: refreshToken, expires_in } = tokens.data
    return { accessToken, refreshToken, tokenExpiresAt: Date.now() + expires_in * 1000 }
  }

  const { error } = tokenErrorSchema.safeParse(answer).data ?? {}
  if (status === 401 || error === 'invalid_client' || error === 'unauthorized_client') {
    throw new PlatformError('internal', "X did not accept this app's own keys. Check X_CLIENT_ID and X_CLIENT_SECRET against console.x.com, then try again.")
  }
  if (status === 429) throw new PlatformError('rate_limited', 'X is limiting how often sign-ins can be renewed.', { retryable: true, retryAfterSeconds })
  // 400 is how OAuth turns down the code or token itself. Anything else says nothing about it.
  if (status !== 400) throw new PlatformError('unavailable', `X could not handle the sign-in (${status}).`, { retryable: true })
  throw new PlatformError('auth', refused)
}

interface Answer {
  status: number
  ok: boolean
  /** Parsed JSON, or undefined when there was none. */
  answer: unknown
  retryAfterSeconds?: number
}

async function send(fetcher: Fetcher, url: string, init: RequestInit, options: { publishes?: boolean; timeoutMs?: number } = {}): Promise<Answer> {
  // `callPlatform` turns every 429 into the same error, but X's body tells a
  // short pause from a daily limit and a used-up allowance.
  let limited: Response | undefined
  const watched = (async (...args: Parameters<Fetcher>) => {
    const response = await fetcher(...args)
    if (response.status === 429) limited = response
    return response
  }) as Fetcher

  try {
    const response = await callPlatform(watched, url, init, { platform: 'X', ...options })
    return { status: response.status, ok: response.ok, answer: await readJson(response) }
  } catch (error) {
    if (!limited || !(error instanceof PlatformError)) throw error
    return { status: 429, ok: false, answer: await readJson(limited), retryAfterSeconds: error.retryAfterSeconds }
  }
}

/** Undefined when the body is empty, not JSON, or the connection drops while it arrives. */
async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    return undefined
  }
}

const hasErrors = (answer: unknown) => z.object({ errors: z.array(z.unknown()).min(1) }).safeParse(answer).success
