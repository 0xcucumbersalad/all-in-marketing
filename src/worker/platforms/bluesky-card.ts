import { publicHttpsUrl } from './bluesky-api'
import type { Fetcher } from './types'

// Reads a page's title, description and picture for its link card. The page is
// chosen by whoever wrote the post, so it is treated as hostile: public https
// hosts only, checked again at each redirect, and capped in time and size.

const DEADLINE_MS = 10_000
const MAX_REDIRECTS = 3
const MAX_PAGE_BYTES = 1_000_000
/** `thumb` in app.bsky.embed.external allows less than an image in a post does. */
const MAX_THUMB_BYTES = 1_000_000
const THUMB_MIME = /^image\/(jpeg|png|webp|gif)$/

export interface LinkPreview {
  title: string
  description: string
  thumb: { bytes: Uint8Array<ArrayBuffer>; mime: string } | null
}

/** Null when the page cannot give a card. Never throws. */
export async function readLinkPreview(fetcher: Fetcher, link: string): Promise<LinkPreview | null> {
  const signal = AbortSignal.timeout(DEADLINE_MS)
  try {
    const page = await openPublic(fetcher, link, 'text/html,application/xhtml+xml', signal)
    if (!page || !/^(text\/html|application\/xhtml\+xml)$/.test(page.mime)) return null
    const html = decode(await readAtMost(page.response, MAX_PAGE_BYTES, 'cut'), page.response.headers.get('content-type'))
    const { title, description, image } = readMeta(html)
    if (!title) return null
    return { title, description, thumb: image ? await readThumb(fetcher, new URL(image, page.url), signal).catch(() => null) : null }
  } catch {
    return null
  }
}

async function readThumb(fetcher: Fetcher, url: URL, signal: AbortSignal): Promise<LinkPreview['thumb']> {
  const image = await openPublic(fetcher, url, 'image/*', signal)
  if (!image || !THUMB_MIME.test(image.mime)) return null
  const bytes = await readAtMost(image.response, MAX_THUMB_BYTES, 'refuse')
  return bytes.length > 0 ? { bytes, mime: image.mime } : null
}

async function openPublic(fetcher: Fetcher, start: string | URL, accept: string, signal: AbortSignal) {
  let url = publicPage(start)
  for (let hop = 0; url && hop <= MAX_REDIRECTS; hop++) {
    const response = await fetcher(url, {
      redirect: 'manual',
      headers: { Accept: accept, 'User-Agent': 'Mozilla/5.0 (compatible; Runsheet link preview)' },
      signal,
    })
    if (response.ok) {
      return { url, response, mime: (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase() }
    }
    await response.body?.cancel()
    const location = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null
    url = location ? publicPage(location, url) : null
  }
  return null
}

function publicPage(value: string | URL, base?: URL): URL | null {
  const url = publicHttpsUrl(value, base)
  return url?.port ? null : url
}

/** Stops reading at the limit, whatever Content-Length claimed. */
async function readAtMost(response: Response, limit: number, over: 'cut' | 'refuse'): Promise<Uint8Array<ArrayBuffer>> {
  const chunks: Uint8Array[] = []
  let total = 0
  const reader = response.body?.getReader()
  while (reader) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    total += value.length
    if (total <= limit) continue
    await reader.cancel()
    if (over === 'refuse') throw new Error('Too large.')
    break
  }
  const bytes = new Uint8Array(Math.min(total, limit))
  let offset = 0
  for (const chunk of chunks) {
    const part = chunk.subarray(0, bytes.length - offset)
    bytes.set(part, offset)
    offset += part.length
  }
  return bytes
}

function decode(bytes: Uint8Array, contentType: string | null): string {
  const declared = /charset=["']?([\w-]+)/i
  const start = new TextDecoder().decode(bytes.subarray(0, 2_048))
  const charset = declared.exec(contentType ?? '')?.[1] ?? declared.exec(start)?.[1] ?? 'utf-8'
  try {
    return new TextDecoder(charset).decode(bytes)
  } catch {
    return new TextDecoder().decode(bytes)
  }
}

// ------------------------------------------------------------- reading meta

// HTMLRewriter would do this, but it exists only in Workers and not in tests.
// META_TAG has nothing after its loop, and ATTRIBUTE starts once per name, so
// a hostile page cannot make either pattern slow.
const META_TAG = /<meta\b(?:[^>"']+|"[^"]*"|'[^']*'|["'])*/gi
const ATTRIBUTE = /(?<![a-z:-])([a-z][a-z:-]{0,30})\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi

function readMeta(html: string): { title: string; description: string; image: string | null } {
  const found = new Map<string, string>()
  for (const [tag] of html.matchAll(META_TAG)) {
    const attributes = new Map(Array.from(tag.matchAll(ATTRIBUTE), (m) => [m[1]!.toLowerCase(), m[2] ?? m[3] ?? m[4] ?? '']))
    const key = (attributes.get('property') ?? attributes.get('name'))?.toLowerCase()
    const content = clean(attributes.get('content') ?? '')
    if (key && content && !found.has(key)) found.set(key, content)
  }
  const first = (...keys: string[]) => keys.map((key) => found.get(key)).find(Boolean)
  const titleStart = html.search(/<title\b/i)
  const titleTag = titleStart < 0 ? undefined : /^<title[^>]*>([^<]*)/i.exec(html.slice(titleStart, titleStart + 2_000))?.[1]

  return {
    title: cut(first('og:title', 'twitter:title') ?? clean(titleTag ?? ''), 300),
    description: cut(first('og:description', 'twitter:description', 'description') ?? '', 1_000),
    image: first('og:image:secure_url', 'og:image', 'og:image:url', 'twitter:image', 'twitter:image:src') ?? null,
  }
}

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', copy: '©', reg: '®', trade: '™',
}

const clean = (value: string) =>
  value
    .replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]{2,8}));/gi, (whole, decimal?: string, hex?: string, name?: string) => {
      if (name) return ENTITIES[name.toLowerCase()] ?? whole
      const code = decimal ? Number(decimal) : parseInt(hex!, 16)
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/\s+/g, ' ')
    .trim()

const cut = (value: string, max: number) => {
  const characters = [...value]
  return characters.length <= max ? value : `${characters.slice(0, max - 1).join('').trimEnd()}…`
}
