import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'
import type {
  AdAudience,
  AdStatus,
  ChannelStatus,
  ConnectProvider,
  EventKind,
  MediaKind,
  PostStatus,
  TargetOptions,
  TargetStatus,
} from '../../shared/contract'
import type { PlatformId } from '../../shared/platforms'

// All times are epoch milliseconds, UTC.

/** A social account we publish to: one X handle, one Facebook Page, and so on. */
export const channels = sqliteTable(
  'channels',
  {
    id: text('id').primaryKey(),
    platform: text('platform').$type<PlatformId>().notNull(),
    /** The platform's own id for the account. */
    externalId: text('external_id').notNull(),
    handle: text('handle').notNull(),
    displayName: text('display_name').notNull(),
    avatarUrl: text('avatar_url'),
    /** Publishes to the built-in fake feed instead of a real platform. */
    isDemo: integer('is_demo', { mode: 'boolean' }).notNull().default(false),
    /** AES-GCM ciphertext of the platform's credentials JSON (lib/crypto.ts). Null for demo accounts. */
    credentials: text('credentials'),
    /** When the access token stops working. Null when it does not expire. */
    tokenExpiresAt: integer('token_expires_at'),
    /** Held while one job refreshes the token, so two never spend the same refresh token. */
    refreshLockedUntil: integer('refresh_locked_until').notNull().default(0),
    status: text('status').$type<ChannelStatus>().notNull().default('active'),
    statusReason: text('status_reason'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [uniqueIndex('channels_platform_external_idx').on(t.platform, t.externalId)],
)

export const posts = sqliteTable(
  'posts',
  {
    id: text('id').primaryKey(),
    /** Shared text. A target can override it. */
    body: text('body').notNull().default(''),
    /** Rolled up from the targets by publish/rollup.ts, never set directly while publishing. */
    status: text('status').$type<PostStatus>().notNull().default('draft'),
    scheduledAt: integer('scheduled_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('posts_scheduled_idx').on(t.scheduledAt), index('posts_status_idx').on(t.status)],
)

export const media = sqliteTable(
  'media',
  {
    id: text('id').primaryKey(),
    /** R2 object key and public path segment. Random, so a URL cannot be guessed. */
    key: text('key').notNull().unique(),
    kind: text('kind').$type<MediaKind>().notNull(),
    mime: text('mime').notNull(),
    filename: text('filename').notNull(),
    bytes: integer('bytes').notNull(),
    width: integer('width'),
    height: integer('height'),
    durationMs: integer('duration_ms'),
    alt: text('alt').notNull().default(''),
    /** R2 multipart upload id while uploading; null once the object is complete. */
    uploadId: text('upload_id'),
    ready: integer('ready', { mode: 'boolean' }).notNull().default(false),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('media_created_idx').on(t.createdAt)],
)

export const postMedia = sqliteTable(
  'post_media',
  {
    postId: text('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    mediaId: text('media_id')
      .notNull()
      .references(() => media.id, { onDelete: 'restrict' }),
    position: integer('position').notNull(),
  },
  (t) => [primaryKey({ columns: [t.postId, t.mediaId] }), index('post_media_media_idx').on(t.mediaId)],
)

/** One post going to one channel. This is the unit of publishing and of failure. */
export const postTargets = sqliteTable(
  'post_targets',
  {
    id: text('id').primaryKey(),
    postId: text('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    channelId: text('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    /** Null means use the post's shared text. */
    bodyOverride: text('body_override'),
    options: text('options', { mode: 'json' }).$type<TargetOptions>().notNull().default({}),
    status: text('status').$type<TargetStatus>().notNull().default('draft'),
    /** Send attempts, not container polls. */
    attempts: integer('attempts').notNull().default(0),
    polls: integer('polls').notNull().default(0),
    /** Set by the job that is publishing right now. Guards against two jobs sending the same target. */
    claimedAt: integer('claimed_at'),
    /** When the next queue message for this target is due. The sweeper re-sends messages that went missing. */
    nextRunAt: integer('next_run_at'),
    /** Progress of multi-step publishing, such as an Instagram container id. */
    state: text('state', { mode: 'json' }).$type<Record<string, unknown>>(),
    externalId: text('external_id'),
    externalUrl: text('external_url'),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    publishedAt: integer('published_at'),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('post_targets_post_channel_idx').on(t.postId, t.channelId),
    index('post_targets_status_idx').on(t.status, t.nextRunAt),
    index('post_targets_updated_idx').on(t.updatedAt),
  ],
)

/** What happened to a target, in order. Shown on the Activity screen. */
export const events = sqliteTable(
  'events',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    postId: text('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    targetId: text('target_id').references(() => postTargets.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<EventKind>().notNull(),
    message: text('message').notNull(),
    at: integer('at').notNull(),
  },
  (t) => [index('events_target_idx').on(t.targetId, t.at), index('events_post_idx').on(t.postId, t.at)],
)

/** What demo accounts have "posted". */
export const demoFeed = sqliteTable(
  'demo_feed',
  {
    id: text('id').primaryKey(),
    channelId: text('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    body: text('body').notNull(),
    mediaKeys: text('media_keys', { mode: 'json' }).$type<string[]>().notNull().default([]),
    at: integer('at').notNull(),
  },
  (t) => [index('demo_feed_channel_idx').on(t.channelId, t.at)],
)

/** One pending sign-in at a platform: created when it starts, removed once accounts are picked. */
export const connectSessions = sqliteTable('connect_sessions', {
  /** Doubles as the OAuth `state` value. */
  id: text('id').primaryKey(),
  provider: text('provider').$type<ConnectProvider>().notNull(),
  codeVerifier: text('code_verifier').notNull(),
  /** AES-GCM ciphertext of ConnectedAccount[] once the platform has called back. */
  accounts: text('accounts'),
  expiresAt: integer('expires_at').notNull(),
})

/** What the owner set on the Settings screen. Wins over the Worker's own variables and secrets (lib/settings.ts). */
export const settings = sqliteTable('settings', {
  key: text('key').$type<'address' | `app:${ConnectProvider}`>().primaryKey(),
  /** The address as it is. App keys as AES-GCM ciphertext of { id, secret }. */
  value: text('value').notNull(),
  updatedAt: integer('updated_at').notNull(),
})

export const adAccounts = sqliteTable('ad_accounts', {
  id: text('id').primaryKey(),
  /** Meta's id, including the `act_` prefix. */
  externalId: text('external_id').notNull().unique(),
  name: text('name').notNull(),
  currency: text('currency').notNull(),
  isDemo: integer('is_demo', { mode: 'boolean' }).notNull().default(false),
  credentials: text('credentials'),
  tokenExpiresAt: integer('token_expires_at'),
  createdAt: integer('created_at').notNull(),
})

/** A published Facebook Page post being promoted. */
export const ads = sqliteTable(
  'ads',
  {
    id: text('id').primaryKey(),
    adAccountId: text('ad_account_id')
      .notNull()
      .references(() => adAccounts.id, { onDelete: 'cascade' }),
    targetId: text('target_id')
      .notNull()
      .references(() => postTargets.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    /** In the ad account currency's smallest unit, as Meta expects. */
    dailyBudget: integer('daily_budget').notNull(),
    startAt: integer('start_at').notNull(),
    endAt: integer('end_at').notNull(),
    audience: text('audience', { mode: 'json' }).$type<AdAudience>().notNull(),
    status: text('status').$type<AdStatus>().notNull().default('creating'),
    campaignId: text('campaign_id'),
    adSetId: text('ad_set_id'),
    creativeId: text('creative_id'),
    externalAdId: text('external_ad_id'),
    errorMessage: text('error_message'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('ads_created_idx').on(t.createdAt)],
)

export * from './auth-schema'
