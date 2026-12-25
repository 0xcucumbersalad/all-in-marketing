import { countCodePoints } from '../text'
import type { Issue, PlatformRules } from './types'

/** Facebook's own advice: a larger PNG can come out pixelated. */
const MAX_CLEAN_PNG_BYTES = 1_000_000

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
    // https://developers.facebook.com/docs/graph-api/reference/page/photos/
    imageMimes: ['image/jpeg', 'image/png'],
    maxImageBytes: 10_000_000,
    // Limits for videos sent by URL: https://developers.facebook.com/docs/graph-api/reference/event/videos/
    videoMimes: ['video/mp4', 'video/quicktime'],
    maxVideoBytes: 1_000_000_000,
    maxVideoMs: 20 * 60_000,
  },
  extraIssues({ media }) {
    return media
      .filter((item) => item.mime === 'image/png' && item.bytes > MAX_CLEAN_PNG_BYTES)
      .map((item): Issue => ({ level: 'warning', message: `${item.filename} is a PNG over 1 MB, which Facebook may show pixelated. A JPEG looks sharper.` }))
  },
}
