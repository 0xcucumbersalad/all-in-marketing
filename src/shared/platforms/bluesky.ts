import { countGraphemes } from '../text'
import type { PlatformRules } from './types'

export const bluesky: PlatformRules = {
  id: 'bluesky',
  name: 'Bluesky',
  maxChars: 300,
  countChars: countGraphemes,
  media: {
    maxImages: 4,
    maxVideos: 1,
    canMix: false,
    required: false,
    imageMimes: ['image/jpeg', 'image/png', 'image/webp'],
    maxImageBytes: 1_000_000,
    videoMimes: ['video/mp4'],
    maxVideoBytes: 100_000_000,
    maxVideoMs: 3 * 60_000,
  },
}
