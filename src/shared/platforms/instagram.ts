import type { DraftMedia } from '../contract'
import { countCodePoints, findHashtags } from '../text'
import type { Issue, PlatformRules } from './types'

// https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/media
const MAX_CAROUSEL_ITEMS = 20
const MAX_HASHTAGS = 30
const MAX_MENTIONS = 20
const MIN_VIDEO_MS = 3_000
const MAX_VIDEO_WIDTH = 1_920

const MENTION_PATTERN = /(?<![\p{L}\p{N}_.@])@[\w.]*\w/gu

export const instagram: PlatformRules = {
  id: 'instagram',
  name: 'Instagram',
  maxChars: 2_200,
  countChars: countCodePoints,
  media: {
    maxImages: MAX_CAROUSEL_ITEMS,
    maxVideos: MAX_CAROUSEL_ITEMS,
    canMix: true,
    required: true,
    imageMimes: ['image/jpeg'],
    maxImageBytes: 8_000_000,
    videoMimes: ['video/mp4', 'video/quicktime'],
    maxVideoBytes: 300_000_000,
    maxVideoMs: 15 * 60_000,
  },
  extraIssues({ text, media }) {
    const issues: Issue[] = []
    const error = (message: string) => issues.push({ level: 'error', message })

    // Too many of one kind is already reported from the limits above.
    const isMixed = media.some((item) => item.kind === 'image') && media.some((item) => item.kind === 'video')
    if (isMixed && media.length > MAX_CAROUSEL_ITEMS) error(`Instagram allows ${MAX_CAROUSEL_ITEMS} items in a carousel.`)
    if (findHashtags(text).length > MAX_HASHTAGS) error(`Instagram allows ${MAX_HASHTAGS} hashtags.`)
    if ((text.match(MENTION_PATTERN)?.length ?? 0) > MAX_MENTIONS) error(`Instagram allows ${MAX_MENTIONS} @ mentions.`)

    for (const item of media) {
      if (item.kind === 'image') {
        const shape = shapeOf(item)
        if (shape && (shape < 0.8 - 0.005 || shape > 1.91 + 0.005)) {
          error(`${item.filename} is too ${shape < 1 ? 'tall' : 'wide'} for an Instagram feed post. Use a shape between 4:5 and 1.91:1.`)
        }
        continue
      }
      if (item.durationMs && item.durationMs < MIN_VIDEO_MS) error(`${item.filename} is shorter than the 3 seconds Instagram needs.`)
      if (item.width && item.width > MAX_VIDEO_WIDTH) {
        error(`${item.filename} is ${item.width.toLocaleString('en')} pixels wide. Instagram allows ${MAX_VIDEO_WIDTH.toLocaleString('en')}.`)
      }
    }

    if (isCropped(media)) issues.push({ level: 'warning', message: 'Instagram crops every image in a carousel to the shape of the first one.' })
    return issues
  },
}

const shapeOf = (item: DraftMedia) => (item.width && item.height ? item.width / item.height : null)

function isCropped([first, ...rest]: DraftMedia[]): boolean {
  const target = first && shapeOf(first)
  if (!target) return false
  return rest.some((item) => {
    const shape = item.kind === 'image' && shapeOf(item)
    return shape && Math.abs(shape / target - 1) > 0.01
  })
}
