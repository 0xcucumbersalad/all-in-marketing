import { countGraphemes } from '../text'
import type { PlatformRules } from './types'

/** The post lexicon has two limits: 300 graphemes, and 3,000 bytes of UTF-8. */
const MAX_BYTES = 3_000

// Limits: packages/api/lexicons/app/bsky/{feed/post,embed/images,embed/video}.json
// in github.com/bluesky-social/atproto. The video service takes QuickTime and
// converts it; its length limit is VIDEO_MAX_DURATION_MS in the official app.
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
    maxImageBytes: 2_000_000,
    videoMimes: ['video/mp4', 'video/quicktime'],
    maxVideoBytes: 300_000_000,
    maxVideoMs: 10 * 60_000,
  },
  extraIssues({ text }) {
    const bytes = new TextEncoder().encode(text).length
    if (bytes <= MAX_BYTES) return []
    return [
      {
        level: 'error',
        message: `Bluesky allows ${MAX_BYTES.toLocaleString('en')} bytes of text and this is ${bytes.toLocaleString('en')}. Emoji take the most room, so use fewer of them.`,
      },
    ]
  },
}
