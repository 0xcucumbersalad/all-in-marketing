import { countCodePoints, findHashtags, findUrls } from '../text'
import type { Issue, PlatformRules } from './types'

// https://developers.facebook.com/documentation/threads/posts

const MAX_ITEMS = 20
const MAX_LINKS = 5
const MAX_RATIO = 10
const MAX_VIDEO_TALLNESS = 100
const MAX_VIDEO_WIDTH = 1920

const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u
const segmenter = new Intl.Segmenter()
const utf8 = new TextEncoder()

/**
 * Threads counts an emoji as its UTF-8 bytes: 4 for most, 25 for a family.
 * The docs do not say how other text is counted or whether signs such as ™ are
 * emoji. We count code points and treat those signs as emoji, so when this is
 * wrong it is a little too high, never a post that Threads refuses.
 */
function countThreadsChars(text: string): number {
  let total = 0
  for (const { segment } of segmenter.segment(text)) {
    total += EMOJI.test(segment) ? utf8.encode(segment).length : countCodePoints(segment)
  }
  return total
}

/** Different links in the text. Threads also counts `www.` addresses without `https://`. */
function countLinks(text: string): number {
  const withScheme = text.replace(/(?<![\w./@-])www\./giu, 'https://www.')
  return new Set(findUrls(withScheme).map((link) => link.value)).size
}

export const threads: PlatformRules = {
  id: 'threads',
  name: 'Threads',
  maxChars: 500,
  countChars: countThreadsChars,
  media: {
    maxImages: MAX_ITEMS,
    maxVideos: MAX_ITEMS,
    canMix: true,
    required: false,
    imageMimes: ['image/jpeg', 'image/png'],
    maxImageBytes: 8_000_000,
    videoMimes: ['video/mp4', 'video/quicktime'],
    maxVideoBytes: 1_000_000_000,
    maxVideoMs: 5 * 60_000,
  },
  extraIssues({ text, media }) {
    const issues: Issue[] = []
    const error = (message: string) => issues.push({ level: 'error', message })

    if (media.length > MAX_ITEMS) error(`Threads allows ${MAX_ITEMS} images and videos in a post.`)
    if (countLinks(text) > MAX_LINKS) error(`Threads allows ${MAX_LINKS} different links in a post.`)
    if (findHashtags(text).length > 1) {
      issues.push({ level: 'warning', message: 'Threads uses only the first hashtag as the topic of the post.' })
    }

    for (const { kind, filename, width, height } of media) {
      if (!width || !height) continue
      const isTall = height > width
      const timesLonger = isTall ? height / width : width / height
      const allowed = isTall && kind === 'video' ? MAX_VIDEO_TALLNESS : MAX_RATIO
      if (timesLonger > allowed) {
        const shape = isTall ? 'tall as it is wide' : 'wide as it is tall'
        error(`${filename} is too ${isTall ? 'tall' : 'wide'} for Threads. Use a shape up to ${allowed} times as ${shape}.`)
      }
      if (kind === 'video' && width > MAX_VIDEO_WIDTH) {
        error(`${filename} is ${width} pixels wide. Threads allows videos up to ${MAX_VIDEO_WIDTH}.`)
      }
    }
    return issues
  },
}
