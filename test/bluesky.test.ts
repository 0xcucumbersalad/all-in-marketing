import { describe, expect, it } from 'vitest'
import { bluesky, newRecordKey } from '../src/worker/platforms/bluesky'
import { PlatformError } from '../src/worker/platforms/errors'
import type { PublishJob } from '../src/worker/platforms/types'
import { blob, credentials, DID, didDoc, fakeNetwork, job, jwt, media, PDS } from './bluesky-fake'

const CREATE = 'com.atproto.repo.createRecord'
const LOOKUP = 'com.atproto.repo.getRecord'
const UPLOAD = 'com.atproto.repo.uploadBlob'
const TOKEN = 'com.atproto.server.getServiceAuth'

const created = () => [200, { uri: 'at://x', cid: 'c' }] as [number, unknown]
const missing = () => [400, { error: 'RecordNotFound', message: 'Could not locate record: at://x' }] as [number, unknown]
const found = () => [200, { uri: 'at://x', value: {} }] as [number, unknown]

const failure = async (promise: Promise<unknown>): Promise<PlatformError> => {
  const error = await promise.then(() => null, (e: unknown) => e)
  expect(error).toBeInstanceOf(PlatformError)
  return error as PlatformError
}

describe('publishing text', () => {
  it('sends the record to the account’s own server, under a key saved beforehand', async () => {
    const order: string[] = []
    const net = fakeNetwork({ [CREATE]: () => (order.push('send'), created()) })
    const { job: work, saved } = job(net.fetch, { text: 'Saímos às nove 🚲\n', options: { blueskyLanguage: 'pt-br' } })
    const save = work.saveState
    work.saveState = async (state) => (order.push('save'), save(state))

    const result = await bluesky.publish(work)
    const [call] = net.sent(CREATE)
    const { rkey } = call!.body
    expect(order).toEqual(['save', 'send'])
    expect(saved).toEqual([{ rkey }])
    expect(call!.url.origin).toBe(PDS)
    expect(call!.headers.get('authorization')).toBe('Bearer access')
    expect(call!.body).toEqual({
      repo: DID,
      collection: 'app.bsky.feed.post',
      rkey,
      record: { $type: 'app.bsky.feed.post', text: 'Saímos às nove 🚲', createdAt: expect.stringMatching(/^\d{4}-.*Z$/), langs: ['pt-BR'] },
    })
    expect(result).toEqual({ kind: 'published', externalId: `at://${DID}/app.bsky.feed.post/${rkey}`, url: `https://bsky.app/profile/${DID}/post/${rkey}` })
  })

  it('resolves mentions, and posts plain text when a lookup breaks', async () => {
    const net = fakeNetwork({
      'com.atproto.identity.resolveHandle': ({ url }) =>
        url.searchParams.get('handle') === 'ana.bsky.social' ? [200, { did: 'did:plc:ana' }] : url.searchParams.get('handle') === 'no.example.com' ? [400, { error: 'InvalidRequest', message: 'Unable to resolve handle' }] : [502, {}],
      [CREATE]: created,
    })
    await bluesky.publish(job(net.fetch, { text: '@ana.bsky.social @no.example.com @down.example.com', options: { blueskyLanguage: 'not a language' } }).job)
    const { record } = net.sent(CREATE)[0]!.body
    expect(record.facets).toEqual([{ index: { byteStart: 0, byteEnd: 16 }, features: [{ $type: 'app.bsky.richtext.facet#mention', did: 'did:plc:ana' }] }])
    expect(record).not.toHaveProperty('langs')
  })

  it('makes record keys that sort by time and pass the lexicon’s pattern', () => {
    const early = newRecordKey(Date.UTC(2026, 0, 1))
    expect(early).toMatch(/^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/)
    expect(newRecordKey(Date.UTC(2026, 0, 1) + 1) > early).toBe(true)
    // A real post, 3n56lpy3egk2z, was made at this moment. Its last characters are random.
    expect(newRecordKey(Date.parse('2026-12-21T12:59:00.122Z')).slice(0, 8)).toBe('3n56lpy3')
  })
})

describe('never posting twice', () => {
  const resumed = (net: ReturnType<typeof fakeNetwork>, overrides: Partial<PublishJob<typeof credentials>> = {}) =>
    job(net.fetch, { state: { rkey: '3k4duaz5vfs2b' }, ...overrides })

  it('returns the earlier post when it did arrive, without sending', async () => {
    const net = fakeNetwork({ [LOOKUP]: found })
    expect(await bluesky.publish(resumed(net).job)).toMatchObject({ kind: 'published', url: `https://bsky.app/profile/${DID}/post/3k4duaz5vfs2b` })
    expect(net.names()).toEqual([LOOKUP])
    expect(Object.fromEntries(net.calls[0]!.url.searchParams)).toEqual({ repo: DID, collection: 'app.bsky.feed.post', rkey: '3k4duaz5vfs2b' })
  })

  it('sends again under the same key when it did not', async () => {
    const net = fakeNetwork({ [LOOKUP]: missing, [CREATE]: created })
    await bluesky.publish(resumed(net).job)
    expect(net.sent(CREATE)[0]!.body.rkey).toBe('3k4duaz5vfs2b')
  })

  it.each([
    ['the server errors', () => [503, {}] as [number, unknown]],
    ['the connection drops', () => new TypeError('fetch failed')],
    ['the refusal is not about the record', () => [400, { error: 'InvalidRequest', message: 'Something else' }] as [number, unknown]],
  ])('sends nothing when the lookup is unclear because %s', async (_, answer) => {
    const net = fakeNetwork({ [LOOKUP]: answer })
    expect(await failure(bluesky.publish(resumed(net).job))).toMatchObject({ delivered: 'maybe', retryable: true })
    expect(net.sent(CREATE)).toHaveLength(0)
  })

  it('looks for the post straight away when sending gets no clear answer', async () => {
    const net = fakeNetwork({ [CREATE]: () => new TypeError('socket closed'), [LOOKUP]: found })
    expect(await bluesky.publish(job(net.fetch).job)).toMatchObject({ kind: 'published' })
    expect(net.sent(CREATE)).toHaveLength(1)
  })

  it('stays unsure when the post is not there yet, since it may still land', async () => {
    const net = fakeNetwork({ [CREATE]: () => [500, {}], [LOOKUP]: missing })
    const { job: work, saved } = job(net.fetch)
    expect(await failure(bluesky.publish(work))).toMatchObject({ code: 'connection_lost', delivered: 'maybe', retryable: true })
    expect(saved.at(-1)).toHaveProperty('rkey')
  })
})

describe('images', () => {
  it('uploads each file and keeps the order, alt text and shape', async () => {
    const net = fakeNetwork({
      [UPLOAD]: async ({ body, headers }) => {
        // The first upload finishes last.
        if (body.byteLength === 20) await new Promise((resolve) => setTimeout(resolve, 20))
        return [200, { blob: blob(`file-${body.byteLength}`, headers.get('content-type')!) }]
      },
      [CREATE]: created,
    })
    const files = [media({ bytes: 20, alt: 'Riders at dawn' }), media({ bytes: 30, mime: 'image/png', width: null, height: null })]
    // A link next to images must not fetch a card.
    await bluesky.publish(job(net.fetch, { text: 'See https://shop.example.com/x', media: files }).job)

    expect(net.sent(UPLOAD).map((call) => [call.url.origin, call.headers.get('content-type')])).toEqual([[PDS, 'image/jpeg'], [PDS, 'image/png']])
    expect(net.sent(CREATE)[0]!.body.record.embed).toEqual({
      $type: 'app.bsky.embed.images',
      images: [
        { image: blob('file-20'), alt: 'Riders at dawn', aspectRatio: { width: 1200, height: 800 } },
        { image: blob('file-30', 'image/png'), alt: '' },
      ],
    })
  })

  it('names the file that was too large', async () => {
    const net = fakeNetwork({ [UPLOAD]: () => [413, { error: 'PayloadTooLarge', message: 'request entity too large' }] })
    const error = await failure(bluesky.publish(job(net.fetch, { media: [media({ filename: 'poster.png' })] }).job))
    expect(error).toMatchObject({ code: 'media', retryable: false, delivered: 'no' })
    expect(error.message).toContain('poster.png')
  })
})

describe('link cards', () => {
  const LINK = 'https://shop.example.com/tyres'
  const text = `Winter tyres are in: ${LINK}.`
  const page = () => new Response('<title>Tyres</title><meta property="og:image" content="/t.png">', { headers: { 'Content-Type': 'text/html' } })
  const picture = () => new Response(new Uint8Array(5), { headers: { 'Content-Type': 'image/png' } })

  it('attaches the page’s title and picture', async () => {
    const net = fakeNetwork({ [LINK]: page, 'https://shop.example.com/t.png': picture, [UPLOAD]: () => [200, { blob: blob('thumb', 'image/png') }], [CREATE]: created })
    await bluesky.publish(job(net.fetch, { text }).job)
    expect(net.sent(CREATE)[0]!.body.record.embed).toEqual({
      $type: 'app.bsky.embed.external',
      external: { uri: LINK, title: 'Tyres', description: '', thumb: blob('thumb', 'image/png') },
    })
    // The account's token must never reach the page.
    expect(net.sent(LINK)[0]!.headers.has('authorization')).toBe(false)
  })

  it('posts without the picture, or without the card, when they fail', async () => {
    const noThumb = fakeNetwork({ [LINK]: page, 'https://shop.example.com/t.png': picture, [UPLOAD]: () => [500, {}], [CREATE]: created })
    await bluesky.publish(job(noThumb.fetch, { text }).job)
    expect(noThumb.sent(CREATE)[0]!.body.record.embed.external).toEqual({ uri: LINK, title: 'Tyres', description: '' })

    const noPage = fakeNetwork({ [LINK]: () => new TypeError('fetch failed'), [CREATE]: created })
    await bluesky.publish(job(noPage.fetch, { text }).job)
    expect(noPage.sent(CREATE)[0]!.body.record).not.toHaveProperty('embed')
  })
})

describe('video', () => {
  const V = 'app.bsky.video.'
  const file = 'https://runsheet.example.com/m/ride.mp4'
  const clip = () => media({ publicUrl: file, kind: 'video', mime: 'video/mp4', filename: 'ride.mp4', bytes: 25, durationMs: 9_000, alt: 'A climb' })
  const token = ({ url }: { url: URL }) => [200, { token: `service-${url.searchParams.get('lxm')}` }] as [number, unknown]
  const processing = (extra = {}) => ({ jobId: 'job-2', did: DID, state: 'JOB_STATE_ENCODING', ...extra })

  it('uploads in parts, waits for processing, then posts', async () => {
    const parts: [string | null, number][] = []
    const net = fakeNetwork({
      [TOKEN]: token,
      [`${V}startUpload`]: () => [200, { jobId: 'up-1', partSizeBytes: 10, partCount: 3, expiresAt: '2026-12-26T00:00:00Z' }],
      [`${V}uploadPart`]: ({ url, body }) => {
        parts.push([url.searchParams.get('partNumber'), body.byteLength])
        return [200, { partNumber: 1, sizeBytes: body.byteLength }]
      },
      [`${V}finishUpload`]: () => [200, { completedJobId: 'job-2', jobStatus: processing({ state: 'JOB_STATE_CREATED' }) }],
    })
    const { job: work, saved } = job(net.fetch, { media: [clip()] })
    const first = await bluesky.publish(work)

    expect(parts).toEqual([['1', 10], ['2', 10], ['3', 5]])
    expect(saved).toEqual([{ video: { file, uploadId: 'up-1' } }])
    expect(first).toMatchObject({ kind: 'pending', state: { video: { file, jobId: 'job-2' } } })
    expect(net.sent(CREATE)).toHaveLength(0)
    expect(net.sent(`${V}startUpload`)[0]!.body).toEqual({ sizeBytes: 25, mimeType: 'video/mp4', durationMs: 9_000, width: 1200, height: 800 })

    // The video service gets a token that only stores files, never the account's own.
    const auth = net.sent(TOKEN)[0]!.url.searchParams
    expect(auth.get('aud')).toBe('did:web:oyster.us-east.host.bsky.network')
    expect(Number(auth.get('exp')) - Date.now() / 1000).toBeLessThanOrEqual(1_800)
    for (const call of net.calls.filter((c) => c.url.host === 'video.bsky.app')) {
      expect(call.headers.get('authorization')).toBe('Bearer service-com.atproto.repo.uploadBlob')
    }

    const state = (first as { state: Record<string, unknown> }).state
    const waiting = fakeNetwork({ [`${V}getJobStatus`]: () => [200, { jobStatus: processing({ progress: 40 }) }] })
    expect(await bluesky.publish(job(waiting.fetch, { media: [clip()], state }).job)).toMatchObject({ kind: 'pending', state })

    const done = fakeNetwork({ [`${V}getJobStatus`]: () => [200, { jobStatus: processing({ state: 'JOB_STATE_COMPLETED', blob: blob('clip', 'video/mp4') }) }], [CREATE]: created })
    expect(await bluesky.publish(job(done.fetch, { media: [clip()], state }).job)).toMatchObject({ kind: 'published' })
    expect(done.sent(CREATE)[0]!.body.record.embed).toEqual({
      $type: 'app.bsky.embed.video',
      video: blob('clip', 'video/mp4'),
      alt: 'A climb',
      aspectRatio: { width: 1200, height: 800 },
    })
  })

  it('sends only the parts that are missing after a crash', async () => {
    const net = fakeNetwork({
      [TOKEN]: token,
      [`${V}getUploadStatus`]: () => [200, { jobId: 'up-1', partSizeBytes: 10, partCount: 3, receivedParts: [1, 3], expiresAt: 'x', state: 'created' }],
      [`${V}uploadPart`]: () => [200, {}],
      [`${V}finishUpload`]: () => [200, { completedJobId: 'job-2', jobStatus: processing() }],
    })
    await bluesky.publish(job(net.fetch, { media: [clip()], state: { video: { file, uploadId: 'up-1' } } }).job)
    const sent = net.sent(`${V}uploadPart`)
    expect(sent.map((call) => call.url.searchParams.get('partNumber'))).toEqual(['2'])
    expect([...new Uint8Array(sent[0]!.body)]).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19])
  })

  it('starts over when the saved upload has expired', async () => {
    const net = fakeNetwork({
      [TOKEN]: token,
      [`${V}getUploadStatus`]: () => [400, { error: 'UploadNotFound' }],
      [`${V}startUpload`]: () => [200, { jobId: 'up-2', partSizeBytes: 100, partCount: 1 }],
      [`${V}uploadPart`]: () => [200, {}],
      [`${V}finishUpload`]: () => [200, { completedJobId: 'job-2', jobStatus: processing() }],
    })
    const { job: work, saved } = job(net.fetch, { media: [clip()], state: { video: { file, uploadId: 'up-1' } } })
    await bluesky.publish(work)
    expect(saved).toEqual([{ video: { file, uploadId: 'up-2' } }])
  })

  it('does not post the old video when the post was given a new one', async () => {
    const net = fakeNetwork({
      [TOKEN]: token,
      [`${V}startUpload`]: () => [200, { jobId: 'up-2', partSizeBytes: 100, partCount: 1 }],
      [`${V}uploadPart`]: () => [200, {}],
      [`${V}finishUpload`]: () => [200, { completedJobId: 'job-3', jobStatus: processing({ jobId: 'job-3' }) }],
    })
    const state = { video: { file: 'https://runsheet.example.com/m/other.mp4', jobId: 'job-2' } }
    expect(await bluesky.publish(job(net.fetch, { media: [clip()], state }).job)).toMatchObject({ kind: 'pending', state: { video: { file, jobId: 'job-3' } } })
  })

  it('uses the blob of a file converted before, even inside a refusal', async () => {
    const net = fakeNetwork({ [`${V}getJobStatus`]: () => [409, processing({ state: 'JOB_STATE_FAILED', error: 'already_exists', blob: blob('clip', 'video/mp4') })], [CREATE]: created })
    expect(await bluesky.publish(job(net.fetch, { media: [clip()], state: { video: { file, jobId: 'job-2' } } }).job)).toMatchObject({ kind: 'published' })
  })

  it('says why a video was refused and forgets it, but keeps the record key', async () => {
    const net = fakeNetwork({ [LOOKUP]: missing, [`${V}getJobStatus`]: () => [200, { jobStatus: processing({ state: 'JOB_STATE_FAILED', failureCode: 'validation_failure', error: 'unsupported_codec' }) }] })
    const { job: work, saved } = job(net.fetch, { media: [clip()], state: { rkey: '3k4duaz5vfs2b', video: { file, jobId: 'job-2' } } })
    expect(await failure(bluesky.publish(work))).toMatchObject({ code: 'media', retryable: false, message: expect.stringContaining('H.264') })
    expect(saved.at(-1)).toEqual({ rkey: '3k4duaz5vfs2b', video: { file } })
  })

  it('uploads again when Bluesky no longer knows the job', async () => {
    // The real answer to an unknown job.
    const net = fakeNetwork({ [`${V}getJobStatus`]: () => [400, { did: '', error: 'invalid jobId', jobId: '', state: '' }] })
    const { job: work, saved } = job(net.fetch, { media: [clip()], state: { video: { file, jobId: 'job-2' } } })
    expect(await failure(bluesky.publish(work))).toMatchObject({ code: 'media', retryable: true })
    expect(saved.at(-1)).toEqual({ video: { file } })
  })

  it('does not blame the account’s sign-in when the video service refuses its token', async () => {
    const net = fakeNetwork({ [TOKEN]: token, [`${V}startUpload`]: () => [401, { error: 'invalid_token', message: 'bad token' }] })
    expect(await failure(bluesky.publish(job(net.fetch, { media: [clip()] }).job))).toMatchObject({ code: 'unavailable', retryable: true })
  })

  it('converts again when the stored video is gone by the time of posting', async () => {
    const net = fakeNetwork({
      [`${V}getJobStatus`]: () => [200, { jobStatus: processing({ state: 'JOB_STATE_COMPLETED', blob: blob('clip', 'video/mp4') }) }],
      [CREATE]: () => [400, { error: 'BlobNotFound', message: 'Could not find blob: clip' }],
    })
    const { job: work, saved } = job(net.fetch, { media: [clip()], state: { video: { file, jobId: 'job-2' } } })
    expect(await failure(bluesky.publish(work))).toMatchObject({ code: 'media', retryable: true, delivered: 'no' })
    expect(Object.keys(saved.at(-1)!)).toEqual(['rkey'])
  })
})

describe('refusals', () => {
  it.each([
    [400, 'ExpiredToken', 'Token has expired', { code: 'unavailable', retryable: true }],
    [400, 'InvalidToken', 'Malformed token', { code: 'auth', retryable: false }],
    [401, 'AuthMissing', '', { code: 'auth', retryable: false }],
    [401, 'AccountTakedown', 'Account has been taken down', { code: 'auth', message: expect.stringContaining('taken this account down') }],
    [401, 'AccountDeactivated', 'Account is deactivated', { code: 'auth', message: expect.stringContaining('deactivated') }],
    [400, 'RateLimitExceeded', '', { code: 'rate_limited', retryable: true }],
    [400, 'InvalidRequest', 'Invalid app.bsky.feed.post record: blob too big (maximum 2000000, got 2000001) at record.embed.images[0].image', { code: 'media', retryable: false }],
    [400, 'InvalidRequest', 'Invalid app.bsky.feed.post record: grapheme too big (maximum 300, got 301) at record.text', { code: 'rejected', message: expect.stringContaining('maximum 300') }],
  ])('%i %s', async (status, error, message, expected) => {
    const net = fakeNetwork({ [CREATE]: () => [status, { error, message }] })
    expect(await failure(bluesky.publish(job(net.fetch).job))).toMatchObject({ delivered: 'no', ...expected })
  })

  it('waits as long as the rate limit says', async () => {
    const reset = Math.floor(Date.now() / 1000) + 120
    const net = fakeNetwork({ [CREATE]: () => new Response('{}', { status: 429, headers: { 'RateLimit-Reset': String(reset) } }) })
    const error = await failure(bluesky.publish(job(net.fetch).job))
    expect(error).toMatchObject({ code: 'rate_limited', retryable: true, delivered: 'no' })
    expect(error.retryAfterSeconds).toBeGreaterThan(100)
  })
})

describe('refresh', () => {
  const REFRESH = 'com.atproto.server.refreshSession'
  const input = (fetch: typeof globalThis.fetch) => ({ env: {} as Env, fetch, credentials })

  it('uses the refresh token at the sign-in server and returns both new tokens', async () => {
    const accessJwt = jwt({ exp: 1_800_000_000 })
    const moved = { ...didDoc, service: [{ id: `${DID}#atproto_pds`, serviceEndpoint: 'https://new.host.bsky.network' }] }
    const net = fakeNetwork({ [REFRESH]: () => [200, { accessJwt, refreshJwt: 'refresh-2', handle: 'northside.bsky.social', did: DID, didDoc: moved }] })
    expect(await bluesky.refresh!(input(net.fetch))).toEqual({
      credentials: { ...credentials, accessJwt, refreshJwt: 'refresh-2', pds: 'https://new.host.bsky.network' },
      tokenExpiresAt: 1_800_000_000_000,
    })
    expect(net.calls[0]).toMatchObject({ verb: 'POST' })
    expect(net.calls[0]!.url.origin).toBe('https://bsky.social')
    expect(net.calls[0]!.headers.get('authorization')).toBe('Bearer refresh')
  })

  it('keeps the known server when the answer names none, or names a private one', async () => {
    for (const extra of [{}, { didDoc: { service: [{ id: '#atproto_pds', serviceEndpoint: 'https://10.0.0.1' }] } }]) {
      const net = fakeNetwork({ [REFRESH]: () => [200, { accessJwt: 'opaque', refreshJwt: 'r', handle: 'h', did: DID, ...extra }] })
      const { credentials: next, tokenExpiresAt } = await bluesky.refresh!(input(net.fetch))
      expect(next.pds).toBe(PDS)
      expect(tokenExpiresAt).toBeGreaterThan(Date.now())
    }
  })

  it.each([
    [400, 'ExpiredToken', { code: 'auth', message: expect.stringContaining('app password') }],
    [400, 'InvalidToken', { code: 'auth' }],
    [401, 'AccountTakedown', { code: 'auth', message: expect.stringContaining('taken this account down') }],
    [502, '', { code: 'unavailable', retryable: true }],
  ])('%i %s', async (status, error, expected) => {
    const net = fakeNetwork({ [REFRESH]: () => [status, { error, message: 'x' }] })
    expect(await failure(bluesky.refresh!(input(net.fetch)))).toMatchObject(expected)
  })
})
