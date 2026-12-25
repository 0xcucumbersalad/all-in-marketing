import { afterEach, describe, expect, it, vi } from 'vitest'
import { x } from '../src/worker/platforms/x'
import { bodyOf, type Call, fakeJob, fakeMedia, fakeVideo, fakeX, json } from './x-fake'

const MB = 1024 * 1024
const created = json({ data: { id: '900', text: 'Sunday ride at nine' } }, 201)
const init = (id: string) => json({ data: { id, media_key: `13_${id}`, expires_after_secs: 86_400 } })
const appended = json({ data: { expires_at: 1_798_000_000 } })
const finalized = (id: string, processing_info?: object) => json({ data: { id, media_key: `13_${id}`, processing_info } })

const segment = (call: Call) => {
  const form = call.body as FormData
  return [Number(form.get('segment_index')), (form.get('media') as File).size]
}

afterEach(() => vi.useRealTimers())

describe('text posts', () => {
  it('sends the text and returns the address of the post', async () => {
    const api = fakeX({ 'POST /2/tweets': created })
    const { job, saved } = fakeJob({ fetch: api.fetch })

    expect(await x.publish(job)).toEqual({ kind: 'published', externalId: '900', url: 'https://x.com/northlane/status/900' })
    expect(api.paths()).toEqual(['POST /2/tweets'])
    expect(api.calls[0]!.headers.get('authorization')).toBe('Bearer access-1')
    expect(bodyOf(api.calls[0])).toEqual({ text: 'Sunday ride at nine' })
    expect(saved).toEqual([{ uploads: [], creating: true }])
  })
})

describe('images', () => {
  it('uploads each one, describes those with alt text, and attaches them in order', async () => {
    const api = fakeX({
      'POST /2/media/upload/initialize': [init('1'), init('2')],
      'POST /2/media/upload/:id/append': appended,
      'POST /2/media/upload/:id/finalize': [finalized('1'), finalized('2')],
      'POST /2/media/metadata': json({ data: { id: '1' } }),
      'POST /2/tweets': created,
    })
    const first = fakeMedia({ alt: ' Six riders on a coast road ' })
    const second = fakeMedia({ mime: 'image/png', filename: 'map.png' })
    const { job } = fakeJob({ fetch: api.fetch, media: [first.media, second.media], text: '' })

    expect(await x.publish(job)).toMatchObject({ kind: 'published' })
    expect(bodyOf(api.to('/initialize')[0])).toEqual({ media_type: 'image/jpeg', media_category: 'tweet_image', total_bytes: 1000 })
    expect(api.to('/append').map(segment)).toEqual([[0, 1000], [0, 1000]])
    expect(api.to('/metadata').map(bodyOf)).toEqual([{ id: '1', metadata: { alt_text: { text: 'Six riders on a coast road' } } }])
    expect(bodyOf(api.to('/tweets')[0])).toEqual({ media: { media_ids: ['1', '2'] } })
  })
})

describe('video', () => {
  const size = 9 * MB + 5

  it('reads and sends segments that cover the file exactly, then waits for processing', async () => {
    const api = fakeX({
      'POST /2/media/upload/initialize': init('7'),
      'POST /2/media/upload/:id/append': appended,
      'POST /2/media/upload/:id/finalize': finalized('7', { state: 'pending', check_after_secs: 12 }),
    })
    const video = fakeVideo(size, { alt: 'Not supported on video' })
    const { job, saved } = fakeJob({ fetch: api.fetch, media: [video.media] })

    expect(await x.publish(job)).toEqual({
      kind: 'pending',
      state: { uploads: [{ id: '7', sent: size, step: 'processing' }], creating: false },
      retryInSeconds: 12,
      message: 'X is processing tour.mp4.',
    })
    expect(video.reads).toEqual([[0, 4 * MB], [4 * MB, 4 * MB], [8 * MB, MB + 5]])
    expect(api.to('/append').map(segment)).toEqual([[0, 4 * MB], [1, 4 * MB], [2, MB + 5]])
    expect(bodyOf(api.calls[0])).toMatchObject({ media_category: 'tweet_video', total_bytes: size })
    expect(saved).toEqual([])
  })

  it('does not send an empty last segment when the size is an exact multiple', async () => {
    const api = fakeX({
      'POST /2/media/upload/initialize': init('7'),
      'POST /2/media/upload/:id/append': appended,
      'POST /2/media/upload/:id/finalize': finalized('7', { state: 'succeeded' }),
      'POST /2/tweets': created,
    })
    const video = fakeVideo(8 * MB)
    await x.publish(fakeJob({ fetch: api.fetch, media: [video.media] }).job)
    expect(api.to('/append').map(segment)).toEqual([[0, 4 * MB], [1, 4 * MB]])
  })

  it('continues from state: checks processing, then posts, without uploading again', async () => {
    const api = fakeX({
      'GET /2/media/upload': [finalized('7', { state: 'in_progress', check_after_secs: 5 }), finalized('7', { state: 'succeeded' })],
      'POST /2/tweets': created,
    })
    const video = fakeVideo(size)
    const state = { uploads: [{ id: '7', sent: size, step: 'processing' }] }

    const waiting = await x.publish(fakeJob({ fetch: api.fetch, media: [video.media], state }).job)
    expect(waiting).toMatchObject({ kind: 'pending', retryInSeconds: 5 })
    if (waiting.kind !== 'pending') throw new Error('Expected pending.')

    expect(await x.publish(fakeJob({ fetch: api.fetch, media: [video.media], state: waiting.state }).job)).toMatchObject({ kind: 'published' })
    expect(api.paths()).toEqual(['GET /2/media/upload', 'GET /2/media/upload', 'POST /2/tweets'])
    expect(Object.fromEntries(api.calls[0]!.url.searchParams)).toEqual({ command: 'STATUS', media_id: '7' })
    expect(video.reads).toEqual([])
  })

  it('resumes at the segment that failed, and gives up when a run gets no further', async () => {
    const api = fakeX({
      'POST /2/media/upload/initialize': init('7'),
      'POST /2/media/upload/:id/append': [appended, new Response('', { status: 503 })],
    })
    const video = fakeVideo(size)
    const broken = await x.publish(fakeJob({ fetch: api.fetch, media: [video.media] }).job)
    expect(broken).toMatchObject({ kind: 'pending', state: { uploads: [{ id: '7', sent: 4 * MB, step: 'sending' }] } })
    if (broken.kind !== 'pending') throw new Error('Expected pending.')

    const again = fakeJob({ fetch: api.fetch, media: [video.media], state: broken.state })
    await expect(x.publish(again.job)).rejects.toMatchObject({ code: 'unavailable', retryable: true, delivered: 'no' })
    expect(api.to('/append').map(segment)).toEqual([[0, 4 * MB], [1, 4 * MB], [1, 4 * MB]])
    expect(api.to('/initialize')).toHaveLength(1)
  })

  it('hands a slow upload over to a new run', async () => {
    vi.useFakeTimers()
    const api = fakeX({
      'POST /2/media/upload/initialize': init('7'),
      'POST /2/media/upload/:id/append': () => {
        vi.setSystemTime(Date.now() + 3 * 60_000)
        return appended
      },
    })
    const result = await x.publish(fakeJob({ fetch: api.fetch, media: [fakeVideo(100 * MB).media] }).job)
    expect(result).toMatchObject({ kind: 'pending', retryInSeconds: 1, state: { uploads: [{ sent: 8 * MB, step: 'sending' }] } })
  })

  it('stops when the stored file is shorter than it should be', async () => {
    const api = fakeX({ 'POST /2/media/upload/initialize': init('7') })
    const video = fakeVideo(size, { read: async () => new ArrayBuffer(10) })
    await expect(x.publish(fakeJob({ fetch: api.fetch, media: [video.media] }).job)).rejects.toMatchObject({ code: 'media', retryable: false })
  })

  it('says what to do when X cannot process the file', async () => {
    const api = fakeX({ 'GET /2/media/upload': finalized('7', { state: 'failed' }) })
    const state = { uploads: [{ id: '7', sent: size, step: 'processing' }] }
    await expect(x.publish(fakeJob({ fetch: api.fetch, media: [fakeVideo(size).media], state }).job)).rejects.toMatchObject({
      code: 'media',
      message: expect.stringContaining('H.264'),
    })
  })
})

describe('never posting twice', () => {
  const cutShort = () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"data":{"id"'))
          controller.error(new Error('reset'))
        },
      }),
      { status: 201 },
    )

  it.each([
    ['a timeout', new DOMException('The operation timed out.', 'TimeoutError') as Error],
    ['a server error', new Response('', { status: 503 })],
    ['a request timeout answer', json({ title: 'Request Timeout' }, 408)],
    ['a success without a post id', json({ errors: [{ title: 'Something' }] })],
    ['an answer cut short', () => cutShort()],
  ])('treats %s while creating the post as maybe delivered', async (_name, reply) => {
    const api = fakeX({ 'POST /2/tweets': typeof reply === 'function' ? reply : [reply] })
    const { job, saved } = fakeJob({ fetch: api.fetch })
    await expect(x.publish(job)).rejects.toMatchObject({ code: 'connection_lost', delivered: 'maybe', retryable: false })
    expect(api.calls).toHaveLength(1)
    expect(saved.at(-1)).toMatchObject({ creating: true })
  })

  it('sends nothing when an earlier run stopped while creating the post', async () => {
    const api = fakeX({})
    const { job } = fakeJob({ fetch: api.fetch, state: { uploads: [], creating: true } })
    await expect(x.publish(job)).rejects.toMatchObject({ delivered: 'maybe' })
    expect(api.calls).toEqual([])
  })

  it('clears the mark when X clearly refused the post, and still reports the refusal if that fails', async () => {
    const api = fakeX({ 'POST /2/tweets': json({ title: 'Forbidden', detail: 'You are not allowed to create a Tweet with duplicate content.', status: 403 }, 403) })
    const { job, saved } = fakeJob({ fetch: api.fetch })
    await expect(x.publish(job)).rejects.toMatchObject({ code: 'duplicate', delivered: 'no' })
    expect(saved.at(-1)).toMatchObject({ creating: false })

    let writes = 0
    const flaky = { ...job, saveState: async () => { if (++writes > 1) throw new Error('D1 is down') } }
    await expect(x.publish(flaky)).rejects.toMatchObject({ code: 'duplicate' })
  })

  it('treats a lost connection before that point as safe to retry', async () => {
    const api = fakeX({ 'POST /2/media/upload/initialize': new TypeError('fetch failed') })
    await expect(x.publish(fakeJob({ fetch: api.fetch, media: [fakeMedia().media] }).job)).rejects.toMatchObject({ code: 'unavailable', delivered: 'no', retryable: true })
  })
})
