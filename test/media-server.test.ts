import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type ApiError, type Media, UPLOAD_PART_BYTES } from '../src/shared/contract'
import { cleanUpAbandonedUploads } from '../src/worker/routes/media'
import { FakeFixedLengthStream, jpegOf, setUp } from './media-fakes'

let t: ReturnType<typeof setUp>
beforeEach(() => {
  t = setUp()
  vi.stubGlobal('FixedLengthStream', FakeFixedLengthStream)
  for (const level of ['warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const start = async (bytes: number, mime = 'image/jpeg', filename = 'poster.jpg'): Promise<Media> => {
  const response = await t.send('POST', '/api/media', { json: { filename, mime, bytes, width: 1080, height: 1350, durationMs: null } })
  expect(response.status).toBe(201)
  return response.json()
}
const sendPart = (id: string, n: number | string, bytes: Uint8Array<ArrayBuffer>, headers?: Record<string, string>) =>
  t.send('PUT', `/api/media/${id}/parts/${n}`, { body: bytes, headers })
const complete = (id: string, ...numbers: number[]) =>
  t.send('POST', `/api/media/${id}/complete`, { json: { parts: numbers.map((partNumber) => ({ partNumber, etag: `etag-${partNumber}` })) } })
const errorOf = async (response: Response) => (await response.json<ApiError>()).error

async function upload(bytes = jpegOf(1_000), mime?: string, filename?: string): Promise<Media> {
  const media = await start(bytes.length, mime, filename)
  expect((await sendPart(media.id, 1, bytes)).status).toBe(200)
  const response = await complete(media.id, 1)
  expect(response.status).toBe(200)
  return response.json()
}

describe('uploading', () => {
  it('puts parts together in order and only then shows the file', async () => {
    const file = jpegOf(UPLOAD_PART_BYTES + 10)
    const media = await start(file.length)
    expect(media).toMatchObject({ ready: false, kind: 'image', usedIn: 0 })
    expect(media.url).toMatch(/^\/m\/[0-9a-z]{24}\.jpg$/)

    await sendPart(media.id, 2, file.slice(UPLOAD_PART_BYTES))
    await sendPart(media.id, 1, file.slice(0, UPLOAD_PART_BYTES))
    expect(await (await t.send('GET', '/api/media')).json()).toEqual([])
    expect((await t.send('GET', media.url)).status).toBe(404)

    const done = await complete(media.id, 2, 1)
    expect(await done.json()).toMatchObject({ id: media.id, ready: true })
    const stored = new Uint8Array(await (await t.send('GET', media.url)).arrayBuffer())
    expect(Buffer.compare(stored, file)).toBe(0)
  })

  it.each([
    ['too short', 1, 999],
    ['too long', 1, 1_001],
    ['past the end', 2, 1_000],
    ['numbered zero', 0, 1_000],
    ['not a number', 'x', 1_000],
  ])('refuses a part that is %s', async (_, n, size) => {
    const media = await start(1_000)
    const response = await sendPart(media.id, n, jpegOf(size))
    expect(response.status).toBeGreaterThanOrEqual(400)
    expect([...t.bucket.uploads.values()][0]!.parts.size).toBe(0)
  })

  it('refuses a part whose Content-Length is wrong before reading it', async () => {
    const media = await start(1_000)
    expect((await sendPart(media.id, 1, jpegOf(1_000), { 'Content-Length': '5' })).status).toBe(400)
  })

  it('refuses to finish while a part is missing, and keeps the upload open', async () => {
    const file = jpegOf(UPLOAD_PART_BYTES + 10)
    const media = await start(file.length)
    await sendPart(media.id, 1, file.slice(0, UPLOAD_PART_BYTES))
    const response = await complete(media.id, 1)
    expect(response.status).toBe(422)
    expect((await errorOf(response)).code).toBe('missing_parts')
    expect(t.bucket.uploads.size).toBe(1)
  })

  it('deletes and refuses a file whose stored size differs from the declared one', async () => {
    const media = await start(1_000)
    await sendPart(media.id, 1, jpegOf(1_000))
    t.sqlite.prepare('UPDATE media SET bytes = 1001').run()
    expect((await complete(media.id, 1)).status).toBe(422)
    expect(t.rowCount()).toBe(0)
    expect(t.bucket.objects.size).toBe(0)
  })

  it.each([
    ['HTML called a JPEG', 'image/jpeg', '<!doctype html><script>alert(1)</script>'],
    ['HEIC called an MP4', 'video/mp4', '\0\0\0\x18ftypheic\0\0\0\0mif1heic'],
    ['QuickTime called an MP4', 'video/mp4', '\0\0\0\x14ftypqt  \0\0\0\0qt  '],
  ])('deletes and refuses %s', async (_, mime, text) => {
    const bytes = new TextEncoder().encode(text)
    const media = await start(bytes.length, mime)
    await sendPart(media.id, 1, bytes)
    const response = await complete(media.id, 1)
    expect(response.status).toBe(422)
    expect((await errorOf(response)).code).toBe('bad_file')
    expect(t.rowCount()).toBe(0)
    expect(t.bucket.objects.size).toBe(0)
  })

  it('gives the same answer when asked to finish twice', async () => {
    const media = await upload()
    const again = await complete(media.id, 1)
    expect(again.status).toBe(200)
    expect(await again.json()).toMatchObject({ id: media.id, ready: true })
  })

  it('recovers when the file was put together but the answer was lost', async () => {
    const media = await start(1_000)
    await sendPart(media.id, 1, jpegOf(1_000))
    t.bucket.onComplete = () => {
      throw new Error('Network connection lost.')
    }
    expect((await complete(media.id, 1)).status).toBe(200)
    expect((await t.send('GET', media.url)).status).toBe(200)
  })

  it('leaves nothing behind when it is canceled while finishing', async () => {
    const media = await start(1_000)
    await sendPart(media.id, 1, jpegOf(1_000))
    t.bucket.onComplete = async () => {
      expect((await t.send('DELETE', `/api/media/${media.id}`)).status).toBe(204)
      t.bucket.objects.set(media.url.slice(3), jpegOf(1_000))
    }
    expect((await complete(media.id, 1)).status).toBe(404)
    expect(t.rowCount()).toBe(0)
    expect(t.bucket.objects.size).toBe(0)
  })
})

describe('alt text', () => {
  it('is saved, and refuses a file that is gone', async () => {
    const media = await upload()
    const response = await t.send('PATCH', `/api/media/${media.id}`, { json: { alt: 'A red bike' } })
    expect(await response.json()).toMatchObject({ id: media.id, alt: 'A red bike' })
    expect((await t.send('PATCH', '/api/media/gone', { json: { alt: '' } })).status).toBe(404)
  })
})

describe('deleting', () => {
  it('removes the file and its row', async () => {
    const media = await upload()
    expect((await t.send('DELETE', `/api/media/${media.id}`)).status).toBe(204)
    expect(t.rowCount()).toBe(0)
    expect(t.bucket.objects.size).toBe(0)
    expect((await t.send('GET', media.url)).status).toBe(404)
  })

  it('refuses while a post uses it, and keeps the file', async () => {
    const media = await upload()
    t.usePost(media.id)
    const response = await t.send('DELETE', `/api/media/${media.id}`)
    expect(response.status).toBe(409)
    expect((await errorOf(response)).message).toContain('poster.jpg is in a post')
    expect(t.rowCount()).toBe(1)
    expect((await t.send('GET', media.url)).status).toBe(200)
  })

  it('cancels an upload that has not finished', async () => {
    const media = await start(1_000)
    expect((await t.send('DELETE', `/api/media/${media.id}`)).status).toBe(204)
    expect(t.bucket.uploads.size).toBe(0)
    expect((await sendPart(media.id, 1, jpegOf(1_000))).status).toBe(404)
  })

  it('never leaves a row without a file when R2 fails', async () => {
    const media = await upload()
    t.bucket.delete = () => Promise.reject(new Error('R2 is down'))
    expect((await t.send('DELETE', `/api/media/${media.id}`)).status).toBe(204)
    expect(t.rowCount()).toBe(0)
    expect((await t.send('GET', media.url)).status).toBe(404)
  })
})

describe('abandoned uploads', () => {
  it('removes only unfinished uploads older than a day that no post uses', async () => {
    const day = 86_400_000
    const now = Date.now()
    const finished = await upload()
    const [old, used, recent] = [await start(1_000), await start(1_000), await start(1_000)]
    t.usePost(used.id)
    t.sqlite.prepare('UPDATE media SET created_at = ?').run(now - day - 1)
    t.sqlite.prepare('UPDATE media SET created_at = ? WHERE id = ?').run(now - day + 1, recent.id)

    expect(await cleanUpAbandonedUploads(t.env, now)).toBe(1)
    const left = t.sqlite.prepare('SELECT id FROM media').all().map((row) => row.id)
    expect(left.toSorted()).toEqual([finished.id, used.id, recent.id].toSorted())
    expect(left).not.toContain(old.id)
    expect(t.bucket.uploads.size).toBe(2)
  })
})

describe('GET /m/:key', () => {
  const size = 1_000
  const file = jpegOf(size)

  it('serves the whole file with headers that keep it cached and harmless', async () => {
    const media = await upload(file)
    const response = await t.send('GET', media.url)
    expect(response.status).toBe(200)
    expect(Object.fromEntries(response.headers)).toMatchObject({
      'content-type': 'image/jpeg',
      'content-length': '1000',
      'accept-ranges': 'bytes',
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
    })
    expect(response.headers.get('content-security-policy')).toMatch(/default-src 'none'.*sandbox/)
  })

  it('answers HEAD with the length and without reading the file', async () => {
    const media = await upload(file)
    t.bucket.calls = []
    const response = await t.send('HEAD', media.url)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-length')).toBe('1000')
    expect(await response.text()).toBe('')
    expect(t.bucket.calls).toEqual([])
  })

  it.each([
    ['bytes=0-0', 206, 0, 0],
    ['bytes=100-199', 206, 100, 199],
    ['bytes=990-', 206, 990, 999],
    ['bytes=990-5000', 206, 990, 999],
    ['bytes=-10', 206, 990, 999],
    ['bytes=-5000', 206, 0, 999],
    ['bytes=0-', 206, 0, 999],
    ['bytes=5-2', 200, 0, 999],
    ['bytes=-', 200, 0, 999],
    ['bytes=0-1,5-6', 200, 0, 999],
    ['lines=1-2', 200, 0, 999],
  ])('answers Range %s with %i', async (range, status, from, to) => {
    const media = await upload(file)
    const response = await t.send('GET', media.url, { headers: { Range: range } })
    expect(response.status).toBe(status)
    expect(response.headers.get('content-length')).toBe(String(to - from + 1))
    expect(response.headers.get('content-range')).toBe(status === 206 ? `bytes ${from}-${to}/${size}` : null)
    expect(Buffer.compare(new Uint8Array(await response.arrayBuffer()), file.slice(from, to + 1))).toBe(0)
  })

  it.each(['bytes=1000-', 'bytes=5000-6000', 'bytes=-0'])('refuses Range %s, which starts past the end', async (range) => {
    const media = await upload(file)
    const response = await t.send('GET', media.url, { headers: { Range: range } })
    expect(response.status).toBe(416)
    expect(response.headers.get('content-range')).toBe('bytes */1000')
  })

  it('answers 304 to a browser that already has it', async () => {
    const media = await upload(file)
    const first = await t.send('GET', media.url)
    const etag = first.headers.get('etag')!
    const modified = first.headers.get('last-modified')!
    const statusFor = async (headers: Record<string, string>) => (await t.send('GET', media.url, { headers })).status

    expect(await statusFor({ 'If-None-Match': etag })).toBe(304)
    expect(await statusFor({ 'If-None-Match': `"other", W/${etag}` })).toBe(304)
    expect(await statusFor({ 'If-None-Match': etag, Range: 'bytes=0-1' })).toBe(304)
    expect(await statusFor({ 'If-Modified-Since': modified })).toBe(304)
    expect(await statusFor({ 'If-None-Match': '"other"', 'If-Modified-Since': modified })).toBe(200)
    expect(await statusFor({ 'If-Modified-Since': 'nonsense' })).toBe(200)
  })

  it('honours If-Range', async () => {
    const media = await upload(file)
    const etag = (await t.send('GET', media.url)).headers.get('etag')!
    const statusFor = async (ifRange: string) => (await t.send('GET', media.url, { headers: { Range: 'bytes=0-1', 'If-Range': ifRange } })).status
    expect(await statusFor(etag)).toBe(206)
    expect(await statusFor('"other"')).toBe(200)
  })

  it('answers 404 for an unknown key', async () => {
    expect((await t.send('GET', '/m/nothing.jpg')).status).toBe(404)
    expect((await t.send('HEAD', '/m/nothing.jpg')).status).toBe(404)
  })
})
