import { countCodePoints } from '../text'
import type { PlatformRules } from './types'

export const facebook: PlatformRules = {
  id: 'facebook',
  name: 'Facebook',
  maxChars: 63_206,
  countChars: countCodePoints,
  media: {
    maxImages: 10,
    maxVideos: 1,
    canMix: false,
    required: false,
    imageMimes: ['image/jpeg', 'image/png'],
    maxImageBytes: 4_000_000,
    videoMimes: ['video/mp4', 'video/quicktime'],
    maxVideoBytes: 1_000_000_000,
    maxVideoMs: 20 * 60_000,
  },
}
