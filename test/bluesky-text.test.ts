import { describe, expect, it, vi } from 'vitest'
import { bluesky } from '../src/shared/platforms/bluesky'
import { type Facet, findFacets } from '../src/worker/platforms/bluesky-text'

const nobody = async () => null

/** What Bluesky will underline: the bytes each facet points at. */
const marked = (text: string, facets: Facet[]) => {
  const bytes = new TextEncoder().encode(text)
  return facets.map(({ index }) => new TextDecoder().decode(bytes.slice(index.byteStart, index.byteEnd)))
}

describe('findFacets', () => {
  it('counts bytes, not characters, after emoji and accents', async () => {
    // The example in Bluesky's own guide, with its published offsets.
    const text = '✨ example mentioning @atproto.com to share the URL 👨‍❤️‍👨 https://en.wikipedia.org/wiki/CBOR.'
    const facets = await findFacets(text, async () => 'did:plc:atproto')
    expect(facets).toEqual([
      { index: { byteStart: 23, byteEnd: 35 }, features: [{ $type: 'app.bsky.richtext.facet#mention', did: 'did:plc:atproto' }] },
      { index: { byteStart: 74, byteEnd: 108 }, features: [{ $type: 'app.bsky.richtext.facet#link', uri: 'https://en.wikipedia.org/wiki/CBOR' }] },
    ])
  })

  it('lines up with the text for accents, flags and tags in one post', async () => {
    const text = 'Promoção já 🇧🇷 em https://loja.example.com/verão?a=1&b=2! (veja https://a.example.com/x) #promoção, #हिन्दी #2026 #1º'
    const facets = await findFacets(text, nobody)
    expect(marked(text, facets)).toEqual(['https://loja.example.com/verão?a=1&b=2', 'https://a.example.com/x', '#promoção', '#हिन्दी', '#1º'])
    expect(facets[2]!.features[0]).toEqual({ $type: 'app.bsky.richtext.facet#tag', tag: 'promoção' })
  })

  it('leaves out links Bluesky would refuse the whole post for', async () => {
    expect(await findFacets('See https://... for more', nobody)).toEqual([])
  })

  it('keeps a mention nobody owns as plain text, and asks once per handle', async () => {
    const resolve = vi.fn(async (handle: string) => (handle === 'ana.bsky.social' ? 'did:plc:ana' : null))
    const text = 'Thanks @Ana.bsky.social, @nobody.example.com, me@mail.example.com and @ana.bsky.social.'
    const facets = await findFacets(text, resolve)
    expect(marked(text, facets)).toEqual(['@Ana.bsky.social', '@ana.bsky.social'])
    expect(resolve.mock.calls.map(([handle]) => handle)).toEqual(['ana.bsky.social', 'nobody.example.com'])
  })

  it('leaves out tags longer than Bluesky allows', async () => {
    expect(await findFacets(`#${'a'.repeat(65)} #${'b'.repeat(64)}`, nobody)).toHaveLength(1)
  })
})

describe('Bluesky rules', () => {
  const issues = (text: string) => bluesky.extraIssues!({ text, media: [], options: {} })

  it('stops text that fits in 300 characters but not in 3,000 bytes', () => {
    const family = '👨‍👩‍👧‍👦'
    expect(bluesky.countChars(family.repeat(130))).toBe(130)
    expect(issues(family.repeat(120))).toEqual([])
    expect(issues(family.repeat(130))[0]).toMatchObject({ level: 'error', message: expect.stringContaining('3,250') })
  })
})
