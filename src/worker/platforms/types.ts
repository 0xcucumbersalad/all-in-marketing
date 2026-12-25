import type { ConnectProvider, MediaKind, TargetOptions } from '../../shared/contract'
import type { PlatformId } from '../../shared/platforms'

export type Fetcher = typeof fetch

export interface PublishMedia {
  kind: MediaKind
  mime: string
  filename: string
  bytes: number
  width: number | null
  height: number | null
  durationMs: number | null
  alt: string
  /** Absolute URL on PUBLIC_URL, for platforms that download media themselves. */
  publicUrl: string
  /** Bytes [offset, offset + length). Read large files in parts: a Worker has 128 MB of memory. */
  read(offset: number, length: number): Promise<ArrayBuffer>
  /** The whole file as a stream, never buffered. */
  stream(): Promise<ReadableStream<Uint8Array>>
}

export interface PublishJob<Credentials = unknown> {
  env: Env
  fetch: Fetcher
  channel: { id: string; externalId: string; handle: string }
  credentials: Credentials
  text: string
  media: PublishMedia[]
  options: TargetOptions
  /**
   * What this adapter last saved or returned as `state`. Null until the target
   * first saves state, then kept across polls and automatic retries.
   */
  state: Record<string, unknown> | null
  /**
   * Persists progress before the step that makes the post public, so that if
   * the job dies, the record says how far it got.
   */
  saveState(state: Record<string, unknown>): Promise<void>
}

export type PublishResult =
  | { kind: 'published'; externalId: string; url: string | null }
  /** The platform is still processing. `publish` runs again with `state` after the delay. */
  | {
      kind: 'pending'
      state: Record<string, unknown>
      retryInSeconds: number
      message: string
      /** Set once the request that makes the post public has gone out, so that giving up means "check this", not "nothing was posted". */
      maybeSent?: boolean
    }

export interface PlatformAdapter<Credentials = unknown> {
  platform: PlatformId
  /** Throws PlatformError when it cannot publish. */
  publish(job: PublishJob<Credentials>): Promise<PublishResult>
  /** Whether a job that died with this `state` may have made the post public. Without it, any saved state means yes. */
  mayHaveSent?(state: Record<string, unknown>): boolean
  /** Refresh when the token has less than this left. Omit when tokens do not expire. */
  refreshWithinMs?: number
  refresh?(input: { env: Env; fetch: Fetcher; credentials: Credentials }): Promise<{
    credentials: Credentials
    tokenExpiresAt: number | null
  }>
}

/** An account found after signing in at a platform. Encrypted before it is stored. */
export interface ConnectedAccount {
  kind: 'channel' | 'ad_account'
  platform: PlatformId | 'meta_ads'
  externalId: string
  handle: string
  displayName: string
  avatarUrl: string | null
  credentials: unknown
  tokenExpiresAt: number | null
  /** Ad accounts only. */
  currency?: string
}

export interface OAuthProvider {
  id: ConnectProvider
  isConfigured(env: Env): boolean
  authorizeUrl(input: { env: Env; state: string; codeChallenge: string; redirectUri: string }): string
  /** Trades the code for tokens and lists every account the person can publish to. */
  exchange(input: {
    env: Env
    fetch: Fetcher
    code: string
    codeVerifier: string
    redirectUri: string
  }): Promise<ConnectedAccount[]>
}
