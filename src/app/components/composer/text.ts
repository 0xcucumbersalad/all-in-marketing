import { PLATFORMS, type PlatformId } from '@shared/platforms'
import { findHashtags, findUrls, type TextRange } from '@shared/text'

/** Where the text stops fitting: everything from this index on is too much. */
export function fitsUntil(platform: PlatformId, text: string): number {
  const { countChars, maxChars } = PLATFORMS[platform]
  if (countChars(text) <= maxChars) return text.length

  // Cut between whole characters, so an emoji is never split in two.
  const cuts = Array.from(new Intl.Segmenter().segment(text), ({ index }) => index)
  let low = 0
  let high = cuts.length - 1
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (countChars(text.slice(0, cuts[middle])) <= maxChars) low = middle
    else high = middle - 1
  }
  const cut = cuts[low] ?? 0
  // Half a link is no use, so the whole link counts as not fitting.
  return findUrls(text).find((url) => url.start < cut && cut < url.end)?.start ?? cut
}

export interface TextPart {
  kind: 'plain' | 'link' | 'hashtag' | 'mention'
  value: string
  start: number
}

const MENTION_PATTERN = /(?<=^|[\s(])@[\p{L}\p{N}_](?:[\p{L}\p{N}_.-]*[\p{L}\p{N}_])?/gu

const findMentions = (text: string): TextRange[] =>
  Array.from(text.matchAll(MENTION_PATTERN), (match) => ({ value: match[0], start: match.index, end: match.index + match[0].length }))

/** Splits text into what the platforms colour and what they do not. */
export function splitText(text: string): TextPart[] {
  const marked = [
    ...findUrls(text).map((range) => ({ ...range, kind: 'link' as const })),
    ...findHashtags(text).map((range) => ({ ...range, kind: 'hashtag' as const })),
    ...findMentions(text).map((range) => ({ ...range, kind: 'mention' as const })),
  ].sort((a, b) => a.start - b.start)

  const parts: TextPart[] = []
  let cursor = 0
  for (const { kind, value, start, end } of marked) {
    if (start < cursor) continue
    if (start > cursor) parts.push({ kind: 'plain', value: text.slice(cursor, start), start: cursor })
    parts.push({ kind, value, start })
    cursor = end
  }
  if (cursor < text.length) parts.push({ kind: 'plain', value: text.slice(cursor), start: cursor })
  return parts
}

/** The part shown before "more", ending at a word. Null when everything is shown. */
export function truncateAt(text: string, limit: { chars: number; lines: number }): string | null {
  const lines = text.split('\n')
  const byLines = lines.length > limit.lines ? lines.slice(0, limit.lines).join('\n') : text
  if (byLines.length <= limit.chars) return byLines === text ? null : byLines.trimEnd()
  const cut = byLines.slice(0, limit.chars)
  const space = cut.search(/\s\S*$/)
  return (space > limit.chars / 2 ? cut.slice(0, space) : cut).trimEnd()
}

/** How X shows a link: no scheme, and shortened. */
export function shortenLink(url: string): string {
  const bare = url.replace(/^https?:\/\/(www\.)?/i, '')
  return bare.length > 27 ? `${bare.slice(0, 26)}…` : bare
}
