import type { Channel, Media, PostTarget } from '../../shared/contract'
import type { schema } from '../db'

// Database rows to API shapes. Credentials and internal fields never leave here.

export const mediaUrl = (key: string) => `/m/${key}`

export function toChannel(row: typeof schema.channels.$inferSelect): Channel {
  return {
    id: row.id,
    platform: row.platform,
    handle: row.handle,
    displayName: row.displayName,
    avatarUrl: row.avatarUrl,
    isDemo: row.isDemo,
    status: row.status,
    statusReason: row.statusReason,
    tokenExpiresAt: row.tokenExpiresAt,
    createdAt: row.createdAt,
  }
}

export function toMedia(row: typeof schema.media.$inferSelect, usedIn: number): Media {
  return {
    id: row.id,
    kind: row.kind,
    mime: row.mime,
    filename: row.filename,
    bytes: row.bytes,
    width: row.width,
    height: row.height,
    durationMs: row.durationMs,
    alt: row.alt,
    url: mediaUrl(row.key),
    ready: row.ready,
    createdAt: row.createdAt,
    usedIn,
  }
}

export function toTarget(row: typeof schema.postTargets.$inferSelect): PostTarget {
  return {
    id: row.id,
    channelId: row.channelId,
    bodyOverride: row.bodyOverride,
    options: row.options,
    status: row.status,
    attempts: row.attempts,
    nextRunAt: row.nextRunAt,
    externalUrl: row.externalUrl,
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
    publishedAt: row.publishedAt,
  }
}
