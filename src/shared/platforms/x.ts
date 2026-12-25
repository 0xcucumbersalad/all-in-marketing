import type { Issue, PlatformRules } from './types'
import { findLinks } from './x-links'

// Weights from https://github.com/twitter/twitter-text/blob/master/config/v3.json,
// explained at https://docs.x.com/fundamentals/counting-characters
const LINK_WEIGHT = 23
const EMOJI_WEIGHT = 2
/** Characters in these ranges count as 1: Latin, Cyrillic, Arabic and so on, plus common punctuation. The rest count as 2. */
const LIGHT_RANGES = [
  [0x0000, 0x10ff],
  [0x2000, 0x200d],
  [0x2010, 0x201f],
  [0x2032, 0x2037],
] as const

/** Whole emoji, however many code points build them, and digits in a keycap. */
const EMOJI = /\p{RGI_Emoji}|[0-9#*]\u20E3/gv

function weightedLength(raw: string): number {
  const text = raw.normalize('NFC')
  let total = 0
  let cursor = 0
  for (const { start, end } of findLinks(text)) {
    total += weigh(text.slice(cursor, start)) + LINK_WEIGHT
    cursor = end
  }
  return total + weigh(text.slice(cursor))
}

function weigh(text: string): number {
  let total = 0
  const rest = text.replace(EMOJI, () => {
    total += EMOJI_WEIGHT
    return ''
  })
  for (const char of rest) {
    const code = char.codePointAt(0)!
    total += LIGHT_RANGES.some(([from, to]) => code >= from && code <= to) ? 1 : 2
  }
  return total
}

const MIN_VIDEO_MS = 500
const WIDEST_VIDEO = 3

export const x: PlatformRules = {
  id: 'x',
  name: 'X',
  // Accounts with X Premium can post more, but nothing here knows which accounts have it.
  maxChars: 280,
  countChars: weightedLength,
  // https://docs.x.com/x-api/media/quickstart/best-practices, for accounts without X Premium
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
  extraIssues({ media }) {
    const issues: Issue[] = []
    for (const { kind, filename, width, height, durationMs } of media) {
      if (kind !== 'video') continue
      if (durationMs && durationMs < MIN_VIDEO_MS) {
        issues.push({ level: 'error', message: `${filename} is too short. X needs at least half a second of video.` })
      }
      if (width && height && Math.max(width / height, height / width) > WIDEST_VIDEO) {
        issues.push({
          level: 'error',
          message: `${filename} is too ${width > height ? 'wide' : 'tall'} for X. Use a shape between 1:3 and 3:1.`,
        })
      }
    }
    return issues
  },
  // https://docs.x.com/x-api/getting-started/pricing: a post, or a post with a link.
  costUsd: ({ text }) => (findLinks(text).length > 0 ? 0.2 : 0.015),
}
