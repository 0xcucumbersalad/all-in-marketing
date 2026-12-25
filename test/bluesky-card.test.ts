import { describe, expect, it } from 'vitest'
import { publicHttpsUrl } from '../src/worker/platforms/bluesky-api'
import { readLinkPreview } from '../src/worker/platforms/bluesky-card'
import { fakeNetwork } from './bluesky-fake'

const html = (head: string, type = 'text/html; charset=utf-8') => new Response(`<!doctype html><html><head>${head}</head>`, { headers: { 'Content-Type': type } })
const redirect = (location: string) => new Response(null, { status: 302, headers: { Location: location } })
const image = (bytes: number, type = 'image/png') => new Response(new Uint8Array(bytes), { headers: { 'Content-Type': type } })

const LINK = 'https://shop.example.com/tyres'

describe('publicHttpsUrl', () => {
  it.each([
    'http://shop.example.com',
    'https://localhost/x',
    'https://localhost./x',
    'https://intranet/x',
    'https://127.0.0.1/x',
    'https://127.0.0.1./x',
    'https://2130706433/x',
    'https://0x7f.1/x',
    'https://169.254.169.254/latest/meta-data',
    'https://[::1]/x',
    'https://[::ffff:10.0.0.1]/x',
    'https://metadata.google.internal/x',
    'https://printer.local/x',
    'https://user:pass@shop.example.com/x',
    'ftp://shop.example.com/x',
    'not a url',
  ])('refuses %s', (url) => expect(publicHttpsUrl(url)).toBeNull())

  it('accepts a public host', () => expect(publicHttpsUrl(LINK)?.href).toBe(LINK))
})

describe('readLinkPreview', () => {
  it('reads title, description and picture, decoding entities', async () => {
    const net = fakeNetwork({
      [LINK]: () =>
        html(`<title>Fallback</title>
          <meta content="Tyres &amp; tubes &#8211; it&#x27;s &amp;lt;on&amp;gt;" property="og:title">
          <meta name='description' content='Plain "words"'>
          <meta property="og:image" content="/img/t.png?a=1&amp;b=2"/>`),
      'https://shop.example.com/img/t.png?a=1&b=2': () => image(4),
    })
    expect(await readLinkPreview(net.fetch, LINK)).toEqual({
      title: "Tyres & tubes – it's &lt;on&gt;",
      description: 'Plain "words"',
      thumb: { bytes: new Uint8Array(4), mime: 'image/png' },
    })
  })

  it('makes no request at all to a private host', async () => {
    const net = fakeNetwork({})
    expect(await readLinkPreview(net.fetch, 'https://192.168.0.1/admin')).toBeNull()
    expect(await readLinkPreview(net.fetch, 'https://shop.example.com:8443/')).toBeNull()
    expect(net.calls).toHaveLength(0)
  })

  it('checks the host again on every redirect', async () => {
    const net = fakeNetwork({ [LINK]: () => redirect('/moved'), 'https://shop.example.com/moved': () => redirect('https://169.254.169.254/latest/meta-data') })
    expect(await readLinkPreview(net.fetch, LINK)).toBeNull()
    expect(net.names()).toEqual([LINK, 'https://shop.example.com/moved'])
  })

  it('stops following a redirect loop', async () => {
    const net = fakeNetwork({ [LINK]: () => redirect(LINK) })
    expect(await readLinkPreview(net.fetch, LINK)).toBeNull()
    expect(net.calls).toHaveLength(4)
  })

  it('refuses a picture on a private host but keeps the card', async () => {
    const net = fakeNetwork({ [LINK]: () => html('<title>Tyres</title><meta property="og:image" content="https://10.0.0.5/t.png">') })
    expect(await readLinkPreview(net.fetch, LINK)).toEqual({ title: 'Tyres', description: '', thumb: null })
    expect(net.calls).toHaveLength(1)
  })

  it.each([
    ['too large', () => image(1_000_001)],
    ['not a picture Bluesky takes', () => image(10, 'image/svg+xml')],
    ['missing', () => new Response('', { status: 404 })],
  ])('drops a picture that is %s', async (_, picture) => {
    const net = fakeNetwork({ [LINK]: () => html('<title>Tyres</title><meta property="og:image" content="/t.png">'), 'https://shop.example.com/t.png': picture })
    expect(await readLinkPreview(net.fetch, LINK)).toMatchObject({ title: 'Tyres', thumb: null })
  })

  it('stops reading an endless page', async () => {
    let sent = 0
    const endless = new ReadableStream({
      pull(controller) {
        sent += 100_000
        controller.enqueue(new TextEncoder().encode((sent === 100_000 ? '<title>Tyres</title>' : '').padEnd(100_000, ' ')))
      },
    })
    const net = fakeNetwork({ [LINK]: () => new Response(endless, { headers: { 'Content-Type': 'text/html' } }) })
    expect((await readLinkPreview(net.fetch, LINK))?.title).toBe('Tyres')
    expect(sent).toBeLessThan(1_500_000)
  })

  it('stays fast on a page built to be slow to parse', async () => {
    const started = Date.now()
    for (const page of ['<meta '.repeat(160_000), `<meta ${'a'.repeat(900_000)}`, '<title'.repeat(160_000), `<meta "${"'".repeat(900_000)}`]) {
      await readLinkPreview(fakeNetwork({ [LINK]: () => html(page) }).fetch, LINK)
    }
    // Generous for a busy machine: parsing in quadratic time would take minutes.
    expect(Date.now() - started).toBeLessThan(10_000)
  }, 15_000)

  it('reads the charset the page declares', async () => {
    const latin = Uint8Array.from([...'<meta charset="iso-8859-1"><title>Promo\u00e7\u00e3o</title>'].map((c) => c.charCodeAt(0)))
    const net = fakeNetwork({ [LINK]: () => new Response(latin, { headers: { 'Content-Type': 'text/html' } }) })
    expect((await readLinkPreview(net.fetch, LINK))?.title).toBe('Promoção')
  })

  it('gives up quietly when the site is down', async () => {
    expect(await readLinkPreview(fakeNetwork({ [LINK]: () => new TypeError('fetch failed') }).fetch, LINK)).toBeNull()
  })
})
