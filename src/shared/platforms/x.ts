import { findUrls } from '../text'
import type { PlatformRules } from './types'

const URL_WEIGHT = 23

/** X counts most Latin text as 1 per character, everything else as 2, and any link as 23. */
function weightedLength(text: string): number {
  let total = 0
  let cursor = 0
  for (const { start, end } of findUrls(text)) {
    total += weigh(text.slice(cursor, start)) + URL_WEIGHT
    cursor = end
  }
  return total + weigh(text.slice(cursor))
}

function weigh(text: string): number {
  let total = 0
  for (const { segment } of new Intl.Segmenter().segment(text.normalize('NFC'))) {
    // An emoji counts as 2 however many code points build it.
    if (/\p{Extended_Pictographic}/u.test(segment)) {
      total += 2
      continue
    }
    for (const char of segment) {
      const code = char.codePointAt(0)!
      const light =
        code <= 0x10ff || (code >= 0x2000 && code <= 0x200d) || (code >= 0x2010 && code <= 0x201f) || (code >= 0x2032 && code <= 0x2037)
      total += light ? 1 : 2
    }
  }
  return total
}

export const x: PlatformRules = {
  id: 'x',
  name: 'X',
  maxChars: 280,
  countChars: weightedLength,
  media: {
    maxImages: 4,
    maxVideos: 1,
    canMix: false,
    required: false,
    imageMimes: ['image/jpeg', 'image/png', 'image/webp'],
    maxImageBytes: 5_000_000,
    videoMimes: ['video/mp4', 'video/quicktime'],
    maxVideoBytes: 512_000_000,
    maxVideoMs: 20 * 60_000,
  },
  // https://docs.x.com/x-api/getting-started/pricing
  costUsd: ({ text }) => (findUrls(text).length > 0 ? 0.2 : 0.015),
}
