import { countCodePoints } from '../text'
import type { PlatformRules } from './types'

export const threads: PlatformRules = {
  id: 'threads',
  name: 'Threads',
  maxChars: 500,
  countChars: countCodePoints,
  media: {
    maxImages: 20,
    maxVideos: 20,
    canMix: true,
    required: false,
    imageMimes: ['image/jpeg', 'image/png'],
    maxImageBytes: 8_000_000,
    videoMimes: ['video/mp4', 'video/quicktime'],
    maxVideoBytes: 1_000_000_000,
    maxVideoMs: 5 * 60_000,
  },
}
