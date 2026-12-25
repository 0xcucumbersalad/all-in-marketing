import { z } from 'zod'
import type { PlatformId } from './platforms/types'

// Zod otherwise tries `eval` for speed, which our Content-Security-Policy blocks
// and the browser then reports as an error. Has to run before the first schema.
z.config({ jitless: true })

// The API contract. The Worker validates requests with these schemas and
// returns these types; the app imports the same types. All times are epoch
// milliseconds, UTC. Every error response is `{ error: { code, message } }`,
// where `message` is written for the person using the app.

export interface ApiError {
  error: { code: string; message: string }
}

const id = z.string().min(1).max(64)
const time = z.number().int().positive()

// ---------------------------------------------------------------- channels

/** `disconnected` channels keep their history but are left out of GET /api/channels. */
export type ChannelStatus = 'active' | 'needs_reconnect' | 'disconnected'

export interface Channel {
  id: string
  platform: PlatformId
  handle: string
  displayName: string
  avatarUrl: string | null
  isDemo: boolean
  status: ChannelStatus
  /** Why it needs reconnecting, in words. */
  statusReason: string | null
  tokenExpiresAt: number | null
  createdAt: number
}

export const connectBlueskySchema = z.object({
  handle: z.string().trim().min(3).max(253),
  appPassword: z.string().trim().min(1).max(100),
  /** For self-hosted accounts. Defaults to https://bsky.social. */
  service: z.url({ protocol: /^https$/ }).optional(),
})
export type ConnectBlueskyInput = z.infer<typeof connectBlueskySchema>

export type ConnectProvider = 'x' | 'meta' | 'threads'

/** Which sign-ins this deployment has app keys for. */
export interface ConnectStatus {
  x: boolean
  meta: boolean
  threads: boolean
  /** Whether Meta can reach this app's address, so Instagram and Threads can fetch media. */
  publicMedia: boolean
}

// ---------------------------------------------------------------- settings

/** The keys of the app that the owner registered at a platform. The secret never comes back out. */
export interface AppKeys {
  /** `saved` on the Settings screen, or set as secrets on the `worker`. Null when there are none. */
  source: 'saved' | 'worker' | null
  id: string | null
  savedAt: number | null
  /** The address to register at the platform. */
  callback: string
}

export interface Settings {
  /** Where platforms send people back to, and where Meta downloads media from. */
  address: string
  /** Whether Meta can reach it. */
  addressIsPublic: boolean
  apps: Record<ConnectProvider, AppKeys>
}

const key = (max: number) =>
  z
    .string()
    .trim()
    .min(6, 'That is too short. Copy the whole value again.')
    .max(max, 'That is too long to be a key. Copy only the value.')
    .regex(/^[\x21-\x7e]+$/, 'There is a space or an unusual character in it. Copy only the value.')

export const saveKeysSchema = z.object({
  id: key(200),
  secret: key(400),
  /**
   * What the person agreed to after being asked. `reconnect`: accounts connected
   * through the old app have to be connected again. `refused`: the platform
   * turned these keys down.
   */
  accept: z.array(z.enum(['reconnect', 'refused'])).max(2).default([]),
})
export type SaveKeysInput = z.input<typeof saveKeysSchema>

/** An account found at a platform after sign-in, waiting to be picked. */
export interface ConnectChoice {
  /** Pass back to POST /api/connect/pending/:id. */
  key: string
  kind: 'channel' | 'ad_account'
  platform: PlatformId | 'meta_ads'
  handle: string
  displayName: string
  avatarUrl: string | null
  alreadyConnected: boolean
}

export const pickAccountsSchema = z.object({ keys: z.array(z.string().max(200)).min(1).max(100) })

// ------------------------------------------------------------------- media

export type MediaKind = 'image' | 'video'

export interface Media {
  id: string
  kind: MediaKind
  mime: string
  filename: string
  bytes: number
  width: number | null
  height: number | null
  durationMs: number | null
  alt: string
  /** Public path, such as `/m/3kf9….jpg`. */
  url: string
  ready: boolean
  createdAt: number
  /** How many posts use it. Media in use cannot be deleted. */
  usedIn: number
}

/** The part of Media that validation needs. */
export type DraftMedia = Pick<Media, 'kind' | 'mime' | 'filename' | 'bytes' | 'width' | 'height' | 'durationMs' | 'ready'>

export const UPLOAD_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime'] as const
export const MAX_UPLOAD_BYTES = 1_000_000_000
/** Every part but the last is exactly this size, as R2 requires. */
export const UPLOAD_PART_BYTES = 8 * 1024 * 1024

export const startUploadSchema = z.object({
  filename: z.string().trim().min(1).max(200),
  mime: z.enum(UPLOAD_MIMES),
  bytes: z.number().int().positive().max(MAX_UPLOAD_BYTES),
  width: z.number().int().positive().max(20_000).nullable(),
  height: z.number().int().positive().max(20_000).nullable(),
  durationMs: z.number().int().positive().nullable(),
})
export type StartUploadInput = z.infer<typeof startUploadSchema>

export const completeUploadSchema = z.object({
  parts: z.array(z.object({ partNumber: z.number().int().min(1).max(10_000), etag: z.string().max(200) })).min(1),
})
export const updateMediaSchema = z.object({ alt: z.string().max(1_500) })

// ------------------------------------------------------------------- posts

/** Per-platform choices. Fields that a platform does not know are ignored. */
export const targetOptionsSchema = z.object({
  /** Instagram: a lone video is always published as a reel. */
  instagramShareReelToFeed: z.boolean().optional(),
  threadsReplyControl: z.enum(['everyone', 'accounts_you_follow', 'mentioned_only']).optional(),
  blueskyLanguage: z.string().max(12).optional(),
})
export type TargetOptions = z.infer<typeof targetOptionsSchema>

/**
 * draft       not scheduled
 * scheduled   waiting for its time
 * queued      handed to the queue, or waiting for an automatic retry
 * publishing  a job is talking to the platform right now
 * waiting     the platform is processing media; we check back
 * published   live
 * failed      the platform refused it, or retries ran out; safe to retry
 * unknown     the connection dropped mid-send, so it may or may not be live.
 *             Never resent automatically: a person checks and says which.
 */
export type TargetStatus = 'draft' | 'scheduled' | 'queued' | 'publishing' | 'waiting' | 'published' | 'failed' | 'unknown'

/** `attention`: at least one target is failed or unknown. `publishing`: at least one is in flight. */
export type PostStatus = 'draft' | 'scheduled' | 'publishing' | 'published' | 'attention'

export interface PostTarget {
  id: string
  channelId: string
  bodyOverride: string | null
  options: TargetOptions
  status: TargetStatus
  attempts: number
  nextRunAt: number | null
  externalUrl: string | null
  errorCode: string | null
  errorMessage: string | null
  publishedAt: number | null
}

export interface Post {
  id: string
  body: string
  status: PostStatus
  scheduledAt: number | null
  media: Media[]
  targets: PostTarget[]
  createdAt: number
  updatedAt: number
}

/** Create and update take the whole post; targets not listed are removed. */
export const savePostSchema = z.object({
  body: z.string().max(70_000),
  mediaIds: z.array(id).max(20),
  targets: z
    .array(z.object({ channelId: id, bodyOverride: z.string().max(70_000).nullable(), options: targetOptionsSchema }))
    .max(50)
    .refine((list) => new Set(list.map((t) => t.channelId)).size === list.length, 'Each account can be picked once.'),
  /** The `updatedAt` this edit is based on. A mismatch returns 409 `stale`. Omit when creating. */
  baseUpdatedAt: time.optional(),
})
export type SavePostInput = z.infer<typeof savePostSchema>

export const scheduleSchema = z.object({ scheduledAt: time })

export const listPostsSchema = z.object({
  /** With `from` and `to`: posts scheduled in [from, to). Without: use `status`. */
  from: z.coerce.number().int().optional(),
  to: z.coerce.number().int().optional(),
  status: z.enum(['draft', 'scheduled', 'publishing', 'published', 'attention']).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
})

/** Retrying a failed target can also fix its text. Leave `bodyOverride` out to keep the text as it was. */
export const retryTargetSchema = z.object({ bodyOverride: z.string().max(70_000).nullable().optional() })
export type RetryTargetInput = z.infer<typeof retryTargetSchema>

/** For a target in `unknown`: what the person found when they looked. */
export const resolveTargetSchema = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('published'), url: z.url({ protocol: /^https$/ }).optional() }),
  z.object({ outcome: z.literal('not_published') }),
])
export type ResolveTargetInput = z.infer<typeof resolveTargetSchema>

// ---------------------------------------------------------------- activity

export type EventKind = 'scheduled' | 'sent' | 'waiting' | 'retrying' | 'published' | 'failed' | 'unknown' | 'resolved' | 'canceled'

export interface ActivityEvent {
  id: number
  kind: EventKind
  message: string
  at: number
}

/** One target with enough of its post to recognise it. */
export interface ActivityItem {
  target: PostTarget
  channel: Pick<Channel, 'id' | 'platform' | 'handle' | 'displayName' | 'avatarUrl' | 'isDemo' | 'status'> & {
    /** The platform's id, for linking to a Page that has no username. */
    externalId: string
  }
  post: { id: string; text: string; scheduledAt: number | null; thumbnailUrl: string | null; mediaCount: number }
  events: ActivityEvent[]
  updatedAt: number
}

export const activityQuerySchema = z.object({
  view: z.enum(['all', 'attention', 'in_flight', 'published']).default('all'),
  channelId: id.optional(),
  cursor: z.string().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(40),
})
export interface ActivityPage {
  items: ActivityItem[]
  nextCursor: string | null
  counts: { attention: number; inFlight: number }
}

export interface DemoFeedItem {
  id: string
  channel: Pick<Channel, 'id' | 'platform' | 'handle' | 'displayName' | 'avatarUrl' | 'isDemo' | 'status'>
  body: string
  mediaUrls: string[]
  at: number
}

// --------------------------------------------------------------------- ads

export type AdStatus = 'creating' | 'paused' | 'active' | 'ended' | 'failed'

export const adAudienceSchema = z
  .object({
    /** ISO 3166-1 alpha-2. */
    countries: z.array(z.string().regex(/^[A-Z]{2}$/)).min(1).max(25),
    ageMin: z.number().int().min(18).max(65),
    ageMax: z.number().int().min(18).max(65),
  })
  .refine((a) => a.ageMin <= a.ageMax, { message: 'The youngest age is above the oldest.', path: ['ageMin'] })
export type AdAudience = z.infer<typeof adAudienceSchema>

export interface AdAccount {
  id: string
  externalId: string
  name: string
  currency: string
  isDemo: boolean
}

/** A published Page post that can be promoted. */
export interface BoostablePost {
  targetId: string
  text: string
  thumbnailUrl: string | null
  channel: Pick<Channel, 'id' | 'handle' | 'displayName' | 'avatarUrl' | 'isDemo'>
  publishedAt: number
  externalUrl: string | null
}

export interface Ad {
  id: string
  name: string
  account: AdAccount
  post: BoostablePost
  /** In the currency's smallest unit. */
  dailyBudget: number
  startAt: number
  endAt: number
  audience: AdAudience
  status: AdStatus
  errorMessage: string | null
  createdAt: number
}

export const createAdSchema = z
  .object({
    adAccountId: id,
    targetId: id,
    name: z.string().trim().min(1).max(120),
    dailyBudget: z.number().int().positive().max(100_000_000),
    startAt: time,
    endAt: time,
    audience: adAudienceSchema,
  })
  .refine((ad) => ad.endAt - ad.startAt >= 24 * 3_600_000, { message: 'An ad runs for at least a day.', path: ['endAt'] })
export type CreateAdInput = z.infer<typeof createAdSchema>

/** Starting an ad spends money, so the total the person agreed to is sent back and checked. */
export const activateAdSchema = z.object({ confirmedTotal: z.number().int().positive() })

/** The most this ad can spend, in the currency's smallest unit. */
export const adTotal = (ad: { dailyBudget: number; startAt: number; endAt: number }) =>
  Math.ceil((ad.endAt - ad.startAt) / 86_400_000) * ad.dailyBudget

// ----------------------------------------------------------------- session

export interface Me {
  user: { id: string; name: string; email: string }
}

export const setupSchema = z.object({
  code: z.string().min(1).max(200),
  name: z.string().trim().min(1).max(100),
  email: z.email().max(200),
  password: z.string().min(10).max(200),
})
export type SetupInput = z.infer<typeof setupSchema>
