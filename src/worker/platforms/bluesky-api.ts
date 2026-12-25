import { Buffer } from 'node:buffer'
import { z } from 'zod'
import { callPlatform, PlatformError } from './errors'
import type { Fetcher } from './types'

/** Encrypted with the channel. The app password itself is never kept: `refreshJwt` replaces it. */
export interface BlueskyCredentials {
  did: string
  /** Where the account signs in, and where its session is renewed. */
  service: string
  /** The server that holds the account's posts and files. For bsky.social accounts it is a different host. */
  pds: string
  accessJwt: string
  refreshJwt: string
}

export const DEFAULT_SERVICE = 'https://bsky.social'

// ------------------------------------------------------------------- hosts

const PRIVATE_SUFFIX = /\.(localhost|local|localdomain|internal|intranet|lan|home|corp|private|home\.arpa|test|invalid|onion)$/

/** A URL that is safe to call on someone's behalf: https, with a public host name. Null for anything else. */
export function publicHttpsUrl(value: string | URL, base?: URL): URL | null {
  if (!URL.canParse(value, base)) return null
  const url = new URL(value, base)
  // URL has already turned 127.1, 0x7f000001 and friends into dotted form.
  const host = url.hostname.replace(/\.$/, '')
  const isIp = host.startsWith('[') || /^[\d.]+$/.test(host)
  if (url.protocol !== 'https:' || url.username || url.password) return null
  return isIp || !host.includes('.') || PRIVATE_SUFFIX.test(host) ? null : url
}

// ------------------------------------------------------------------- calls

/** A clear refusal (3xx or 4xx). `code` is the lexicon's error name, such as `ExpiredToken`. */
export class XrpcError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body: unknown,
  ) {
    super(message)
    this.name = 'XrpcError'
  }
}

const errorSchema = z.object({ error: z.string().catch(''), message: z.string().catch('') }).catch({ error: '', message: '' })

export interface XrpcCall<S extends z.ZodType> {
  fetch: Fetcher
  host: string
  method: string
  verb: 'GET' | 'POST'
  answer: S
  token?: string
  params?: Record<string, string>
  json?: unknown
  file?: { bytes: BufferSource; mime: string }
  /** See `callPlatform`. */
  publishes?: boolean
  timeoutMs?: number
}

/** One XRPC request. Throws XrpcError for a refusal and PlatformError for everything `callPlatform` handles. */
export async function xrpc<S extends z.ZodType>(call: XrpcCall<S>): Promise<z.output<S>> {
  const url = new URL(`/xrpc/${call.method}`, call.host)
  for (const [key, value] of Object.entries(call.params ?? {})) url.searchParams.set(key, value)

  const headers = new Headers({ Accept: 'application/json' })
  if (call.token) headers.set('Authorization', `Bearer ${call.token}`)
  if (call.json !== undefined) headers.set('Content-Type', 'application/json')
  if (call.file) headers.set('Content-Type', call.file.mime)

  const response = await callPlatform(
    call.fetch,
    url,
    { method: call.verb, headers, body: call.file?.bytes ?? (call.json === undefined ? undefined : JSON.stringify(call.json)) },
    { platform: 'Bluesky', publishes: call.publishes, timeoutMs: call.timeoutMs },
  )
  const body: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const { error, message } = errorSchema.parse(body)
    throw new XrpcError(response.status, error, message || error || `status ${response.status}`, body)
  }
  const answer = call.answer.safeParse(body)
  if (!answer.success) throw new PlatformError('unavailable', 'Bluesky sent an answer we could not read.', { retryable: true })
  return answer.data
}

/** A stored file, passed back to Bluesky exactly as it gave it to us. */
export const blobSchema = z.looseObject({ ref: z.object({ $link: z.string() }), mimeType: z.string(), size: z.number() })
export type Blob = z.output<typeof blobSchema>

export async function uploadBlob(fetcher: Fetcher, credentials: BlueskyCredentials, file: { bytes: BufferSource; mime: string }): Promise<Blob> {
  const { blob } = await xrpc({
    fetch: fetcher,
    host: credentials.pds,
    method: 'com.atproto.repo.uploadBlob',
    verb: 'POST',
    token: credentials.accessJwt,
    file,
    timeoutMs: 60_000,
    answer: z.object({ blob: blobSchema }),
  })
  return blob
}

// ---------------------------------------------------------------- sessions

export const sessionSchema = z.object({
  accessJwt: z.string().min(1),
  refreshJwt: z.string().min(1),
  handle: z.string(),
  did: z.string().startsWith('did:'),
  didDoc: z.unknown().optional(),
  active: z.boolean().optional(),
  status: z.string().optional(),
})
export type Session = z.output<typeof sessionSchema>

const didDocSchema = z.object({ service: z.array(z.object({ id: z.string(), serviceEndpoint: z.unknown() })) })

/** The server an account's public record names. */
export function pdsFrom(didDoc: unknown): string | null {
  const services = didDocSchema.safeParse(didDoc).data?.service ?? []
  const endpoint = services.find((service) => service.id.endsWith('#atproto_pds'))?.serviceEndpoint
  return typeof endpoint === 'string' ? (publicHttpsUrl(endpoint)?.origin ?? null) : null
}

/** `knownPds` is used when the server leaves the DID document out of its answer, as it may. */
export const toCredentials = (session: Session, service: string, knownPds = service): BlueskyCredentials => ({
  did: session.did,
  service,
  pds: pdsFrom(session.didDoc) ?? knownPds,
  accessJwt: session.accessJwt,
  refreshJwt: session.refreshJwt,
})

const claimsSchema = z.object({ exp: z.number().optional(), scope: z.string().optional() })

/** What a token says about itself. Not verified: we only read tokens that Bluesky just gave us. */
export function readClaims(jwt: string): z.output<typeof claimsSchema> {
  try {
    return claimsSchema.parse(JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString()))
  } catch {
    return {}
  }
}

/** Access tokens last two hours today. A server whose tokens cannot be read gets renewed hourly. */
export const accessExpiresAt = (accessJwt: string) => (readClaims(accessJwt).exp ?? Math.floor(Date.now() / 1000) + 3_600) * 1000

// ------------------------------------------------------------------ errors

/** Turns a refusal into words. `what` names the thing refused, such as "this post" or a filename. */
export function explain(error: XrpcError, what = 'this post'): PlatformError {
  const said = error.message.replace(/[.\s]*$/, '.')
  switch (error.code) {
    case 'ExpiredToken':
      // Not `auth`: renewing the session fixes this, so nobody has to reconnect.
      return new PlatformError('unavailable', 'The Bluesky sign-in ran out and is being renewed.', { retryable: true })
    case 'AccountTakedown':
    case 'AccountSuspended':
      return new PlatformError('auth', 'Bluesky has taken this account down. Sign in at bsky.app to see why, then reconnect it here.')
    case 'AccountDeactivated':
      return new PlatformError('auth', 'This Bluesky account is deactivated. Reactivate it at bsky.app, then reconnect it here.')
    case 'RateLimitExceeded':
      return new PlatformError('rate_limited', 'Bluesky is limiting how often we can post.', { retryable: true })
    case 'BlobNotFound':
      return new PlatformError('media', 'Bluesky dropped the uploaded media before the post was made. It needs uploading again.', { retryable: true })
  }
  if (error.code === 'InvalidToken' || error.status === 401 || error.status === 403) {
    return new PlatformError('auth', 'Bluesky no longer accepts the sign-in for this account. Reconnect it with a new app password.')
  }
  if (error.status === 413 || /TooLarge$/.test(error.code) || /blob too (big|large)/i.test(error.message)) {
    return new PlatformError('media', `Bluesky says ${what} has a file that is too large. Use a smaller one, then retry. (${said})`)
  }
  if (error.status < 400 || error.status === 404) {
    return new PlatformError('unavailable', `Bluesky did not answer as expected (${error.status}).`, { retryable: true })
  }
  return new PlatformError('rejected', `Bluesky refused ${what}: ${said}`)
}
