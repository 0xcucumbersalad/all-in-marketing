import { Buffer } from 'node:buffer'
import type { ConnectProvider, ConnectStatus } from '../../shared/contract'
import { HttpError } from '../lib/http'
import { PlatformError, type PlatformErrorCode } from '../platforms/errors'
import type { Fetcher, OAuthProvider } from '../platforms/types'
import { metaProvider } from './meta'
import { threadsProvider } from './threads'
import { xProvider } from './x'

const providers: Record<ConnectProvider, OAuthProvider> = { x: xProvider, meta: metaProvider, threads: threadsProvider }

export const findProvider = (id: string): OAuthProvider | null => (Object.hasOwn(providers, id) ? providers[id as ConnectProvider] : null)

/** Workers' `fetch` throws when it is called as a method of another object, as in `input.fetch(url)`. */
export const plainFetch: Fetcher = (input: RequestInfo | URL, init?: RequestInit) => fetch(input, init)

/**
 * Why a sign-in ended without accounts. The code travels in the URL as
 * /accounts?connect_error=<code>, and the Accounts screen has words for each.
 */
export const CONNECT_ERRORS = [
  'cancelled',
  'refused',
  'expired',
  'other_browser',
  'no_accounts',
  'unavailable',
  'rate_limited',
  'billing',
  'not_configured',
  'app_setup',
  'wrong_address',
  'failed',
] as const
export type ConnectErrorCode = (typeof CONNECT_ERRORS)[number]

export class ConnectFailure extends Error {
  constructor(readonly code: ConnectErrorCode) {
    super(code)
    this.name = 'ConnectFailure'
  }
}

const byPlatformError: Record<PlatformErrorCode, ConnectErrorCode> = {
  auth: 'refused',
  rejected: 'refused',
  rate_limited: 'rate_limited',
  billing: 'billing',
  unavailable: 'unavailable',
  connection_lost: 'unavailable',
  duplicate: 'failed',
  media: 'failed',
  // During a sign-in, this is the platform turning down our app and not the person.
  internal: 'app_setup',
}

/** Reduces whatever a provider threw to one of our codes. Its message may quote the platform, so it goes nowhere. */
export function failureCode(error: unknown): ConnectErrorCode {
  if (error instanceof ConnectFailure) return error.code
  if (error instanceof PlatformError) return byPlatformError[error.code]
  if (error instanceof HttpError) return CONNECT_ERRORS.find((code) => code === error.code) ?? 'failed'
  return 'failed'
}

/** Adapters write PlatformError messages for the person; routes answer with HttpError. */
export const toHttpError = (error: PlatformError) => new HttpError(error.retryable ? 503 : 422, error.code, error.message)

export const redirectUri = (env: Env, provider: ConnectProvider) => new URL(`/api/connect/${provider}/callback`, env.PUBLIC_URL).href

export async function codeChallenge(verifier: string): Promise<string> {
  return Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))).toString('base64url')
}

const LOCAL_HOST =
  /^(localhost|.+\.(localhost|local|internal|test)|0\.0\.0\.0|(127|10)(\.\d+){3}|192\.168(\.\d+){2}|169\.254(\.\d+){2}|172\.(1[6-9]|2\d|3[01])(\.\d+){2}|\[.+\])$/

/** Whether Meta's servers can download media from this address. */
export function isPublicAddress(address: string): boolean {
  if (!URL.canParse(address)) return false
  const { protocol, hostname } = new URL(address)
  return protocol === 'https:' && !LOCAL_HOST.test(hostname)
}

export const connectStatus = (env: Env): ConnectStatus => ({
  x: xProvider.isConfigured(env),
  meta: metaProvider.isConfigured(env),
  threads: threadsProvider.isConfigured(env),
  publicMedia: isPublicAddress(env.PUBLIC_URL),
})
