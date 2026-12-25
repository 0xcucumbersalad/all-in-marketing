import { countGraphemes, findUrls } from '../../shared/text'

// Facets mark the parts of a post that are links, hashtags and mentions. Their
// positions count bytes of UTF-8, not JavaScript string positions.
// https://github.com/bluesky-social/atproto/blob/main/packages/api/lexicons/app/bsky/richtext/facet.json

type Feature =
  | { $type: 'app.bsky.richtext.facet#link'; uri: string }
  | { $type: 'app.bsky.richtext.facet#tag'; tag: string }
  | { $type: 'app.bsky.richtext.facet#mention'; did: string }

export interface Facet {
  index: { byteStart: number; byteEnd: number }
  features: [Feature]
}

interface Span {
  value: string
  start: number
  end: number
}

// These follow packages/api/src/rich-text/util.ts, so that a tag or mention
// typed here covers the same characters as one typed in the Bluesky app.
const TAG = /(?<=^|\s)[#＃]((?!\ufe0f)[^\s\u00AD\u2060\u200A-\u200D\u20e2]*[^\d\s\p{P}\u00AD\u2060\u200A-\u200D\u20e2][^\s\u00AD\u2060\u200A-\u200D\u20e2]*)/gu
const MENTION = /(?<=^|[\s(])@([a-zA-Z0-9.-]+)\b/g
const HANDLE = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/i
const MAX_TAG_GRAPHEMES = 64

export const isHandle = (value: string) => value.length <= 253 && HANDLE.test(value)

/** Links that Bluesky will accept as one. */
export const findLinks = (text: string): Span[] => findUrls(text).filter(({ value }) => URL.canParse(value))

const findTags = (text: string): Span[] =>
  Array.from(text.matchAll(TAG), (match) => {
    const value = match[1]!.replace(/\p{P}+$/u, '')
    return { value, start: match.index, end: match.index + 1 + value.length }
  }).filter(({ value }) => value && countGraphemes(value) <= MAX_TAG_GRAPHEMES)

const findMentions = (text: string): Span[] =>
  Array.from(text.matchAll(MENTION), (match) => ({ value: match[1]!.toLowerCase(), start: match.index, end: match.index + match[0].length })).filter(
    ({ value }) => isHandle(value),
  )

/** `resolveHandle` returns null for a handle that is nobody's, and that mention stays plain text. */
export async function findFacets(text: string, resolveHandle: (handle: string) => Promise<string | null>): Promise<Facet[]> {
  const mentions = findMentions(text)
  const handles = [...new Set(mentions.map(({ value }) => value))]
  const dids = new Map(await Promise.all(handles.map(async (handle) => [handle, await resolveHandle(handle)] as const)))

  const encoder = new TextEncoder()
  const bytesBefore = (position: number) => encoder.encode(text.slice(0, position)).length
  const facet = ({ start, end }: Span, feature: Feature): Facet => ({
    index: { byteStart: bytesBefore(start), byteEnd: bytesBefore(end) },
    features: [feature],
  })

  return [
    ...findLinks(text).map((span) => facet(span, { $type: 'app.bsky.richtext.facet#link', uri: span.value })),
    ...findTags(text).map((span) => facet(span, { $type: 'app.bsky.richtext.facet#tag', tag: span.value })),
    ...mentions.flatMap((span) => {
      const did = dids.get(span.value)
      return did ? [facet(span, { $type: 'app.bsky.richtext.facet#mention', did })] : []
    }),
  ].sort((a, b) => a.index.byteStart - b.index.byteStart)
}
