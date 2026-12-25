import type { DraftMedia, TargetOptions } from '../contract'

export const PLATFORM_IDS = ['x', 'bluesky', 'facebook', 'instagram', 'threads'] as const
export type PlatformId = (typeof PLATFORM_IDS)[number]

export interface MediaLimits {
  /** Most images in one post. */
  maxImages: number
  maxVideos: number
  /** Whether images and videos can go in the same post. */
  canMix: boolean
  /** Whether the platform refuses a post with no media. */
  required: boolean
  imageMimes: readonly string[]
  maxImageBytes: number
  videoMimes: readonly string[]
  maxVideoBytes: number
  maxVideoMs: number
}

export interface Issue {
  /** `error` blocks scheduling. `warning` is shown but does not block. */
  level: 'error' | 'warning'
  message: string
}

/**
 * What a platform allows. Shared by the composer (live checks) and the API
 * (the same checks again before anything is scheduled).
 */
export interface PlatformRules {
  id: PlatformId
  name: string
  maxChars: number
  /** Length the way this platform counts it. */
  countChars(text: string): number
  media: MediaLimits
  /** Checks beyond length, media counts, types and sizes, which `validate.ts` already does. */
  extraIssues?(draft: { text: string; media: DraftMedia[]; options: TargetOptions }): Issue[]
  /** What the platform charges us to send this post, in US dollars. Omit when free. */
  costUsd?(draft: { text: string }): number
}
