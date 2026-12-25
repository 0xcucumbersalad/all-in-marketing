import { describe, expect, it, vi } from 'vitest'
import type { DraftMedia } from '../src/shared/contract'
import { validateTarget } from '../src/shared/validate'
import { facebook } from '../src/worker/platforms/facebook'
import { type Call, env, failure, fakeGraph, fakeJob, graphError, image, video } from './meta-fake'

vi.spyOn(console, 'warn').mockImplementation(() => {})

const PERMALINK = 'https://www.facebook.com/northside/posts/1'

function page(overrides: (call: Call) => object | undefined = () => undefined) {
  let photos = 0
  return fakeGraph((call) => {
    const override = overrides(call)
    if (override) return override
    if (call.path === 'acct/photos') return { id: `photo-${++photos}` }
    if (call.path === 'acct/feed') return { id: 'acct_1' }
    if (call.path === 'acct/videos') return { id: 'video-1' }
    if (call.params.fields === 'permalink_url') return { permalink_url: PERMALINK }
    return graphError({ code: 100 })
  })
}

describe('text and links', () => {
  it('posts text and returns the permalink', async () => {
    const graph = page()
    const { job, last } = fakeJob({ fetch: graph.fetch })
    expect(await facebook.publish(job)).toEqual({ kind: 'published', externalId: 'acct_1', url: PERMALINK })
    expect(graph.sent()).toEqual(['POST acct/feed', 'GET acct_1'])
    expect(graph.calls[0]!.params).toMatchObject({ message: 'Open at 9.' })
    expect(graph.calls[0]!.params.link).toBeUndefined()
    expect(last()).toMatchObject({ postId: 'acct_1' })
  })

  it('sends the first link so Facebook builds a preview', async () => {
    const graph = page()
    await facebook.publish(fakeJob({ fetch: graph.fetch, text: 'Book: https://a.example/x. Or https://b.example' }).job)
    expect(graph.calls[0]!.params).toMatchObject({ message: 'Book: https://a.example/x. Or https://b.example', link: 'https://a.example/x' })
  })

  it('does not repeat a post that is only a link as text', async () => {
    const graph = page()
    await facebook.publish(fakeJob({ fetch: graph.fetch, text: 'https://a.example' }).job)
    expect(graph.calls[0]!.params).toMatchObject({ link: 'https://a.example' })
    expect(graph.calls[0]!.params.message).toBeUndefined()
  })

  it('still counts as published when the permalink cannot be read', async () => {
    const graph = page((call) => (call.method === 'GET' ? new TypeError('network') : undefined))
    expect(await facebook.publish(fakeJob({ fetch: graph.fetch }).job)).toEqual({ kind: 'published', externalId: 'acct_1', url: 'https://www.facebook.com/acct_1' })
  })

  it('still counts as published when saving the result fails', async () => {
    const graph = page()
    const { job } = fakeJob({ fetch: graph.fetch })
    let saves = 0
    job.saveState = async () => {
      if (++saves > 1) throw new Error('D1 is down')
    }
    expect(await facebook.publish(job)).toMatchObject({ kind: 'published' })
  })
})

describe('photos', () => {
  const media = [image('a', { alt: 'A bike' }), image('b')]

  it('uploads each unpublished, then sends one post', async () => {
    const graph = page()
    await facebook.publish(fakeJob({ fetch: graph.fetch, media, text: 'See https://a.example' }).job)
    expect(graph.sent()).toEqual(['POST acct/photos', 'POST acct/photos', 'POST acct/feed', 'GET acct_1'])
    expect(graph.calls[0]!.params).toMatchObject({ url: media[0]!.publicUrl, published: 'false', alt_text_custom: 'A bike' })
    expect(graph.calls[2]!.params).toMatchObject({ message: 'See https://a.example', attached_media: '[{"media_fbid":"photo-1"},{"media_fbid":"photo-2"}]' })
    expect(graph.calls[2]!.params.link).toBeUndefined()
  })

  it('does not upload again after a failure between uploads', async () => {
    let fail = true
    const graph = page((call) => (fail && call.params.url === media[1]!.publicUrl ? graphError({ code: 2 }, 500) : undefined))
    const first = fakeJob({ fetch: graph.fetch, media })
    expect(await failure(facebook.publish(first.job))).toMatchObject({ retryable: true, delivered: 'no' })

    fail = false
    graph.calls.length = 0
    await facebook.publish(fakeJob({ fetch: graph.fetch, media, state: first.last() }).job)
    expect(graph.sent()).toEqual(['POST acct/photos', 'POST acct/feed', 'GET acct_1'])
    expect(graph.calls[0]!.params.url).toBe(media[1]!.publicUrl)
  })

  it('uploads again once Facebook has deleted the unpublished photos', async () => {
    const graph = page()
    const old = Object.fromEntries(media.map((item) => [item.publicUrl, { id: 'old', at: Date.now() - 24 * 3_600_000 }]))
    await facebook.publish(fakeJob({ fetch: graph.fetch, media, state: { photos: old, polls: 0 } }).job)
    expect(graph.calls[2]!.params.attached_media).toBe('[{"media_fbid":"photo-1"},{"media_fbid":"photo-2"}]')
  })

  it('refuses before calling Facebook when the media is not on the internet', async () => {
    const graph = page()
    const error = await failure(facebook.publish(fakeJob({ fetch: graph.fetch, media, env: { ...env, PUBLIC_URL: 'http://localhost:5180' } }).job))
    expect(error.code).toBe('media')
    expect(graph.calls).toEqual([])
  })
})

describe('never posting twice', () => {
  it('saves a marker before sending', async () => {
    const seen: unknown[] = []
    const { job, last } = fakeJob({ fetch: page((call) => void (call.path === 'acct/feed' && seen.push(last()))).fetch })
    await facebook.publish(job)
    expect(seen).toEqual([expect.objectContaining({ sending: true })])
  })

  it('asks a person when the connection drops, and does not send again from that state', async () => {
    const graph = page((call) => (call.path === 'acct/feed' ? new TypeError('network') : undefined))
    const first = fakeJob({ fetch: graph.fetch })
    expect(await failure(facebook.publish(first.job))).toMatchObject({ code: 'connection_lost', delivered: 'maybe' })

    const again = page()
    expect(await failure(facebook.publish(fakeJob({ fetch: again.fetch, state: first.last() }).job))).toMatchObject({ delivered: 'maybe' })
    expect(again.calls).toEqual([])
  })

  it('clears the marker on a clear refusal but keeps the photos, so a retry sends', async () => {
    let limited = true
    const media = [image('a')]
    const graph = page((call) => (limited && call.path === 'acct/feed' ? graphError({ code: 32 }, 429) : undefined))
    const first = fakeJob({ fetch: graph.fetch, media })
    expect(await failure(facebook.publish(first.job))).toMatchObject({ code: 'rate_limited', delivered: 'no' })
    expect(first.last()).not.toHaveProperty('sending')

    limited = false
    graph.calls.length = 0
    expect(await facebook.publish(fakeJob({ fetch: graph.fetch, media, state: first.last() }).job)).toMatchObject({ kind: 'published' })
    expect(graph.sent()).toEqual(['POST acct/feed', 'GET acct_1'])
  })

  it('finishes from the post id when the last run stopped after sending', async () => {
    const graph = page()
    expect(await facebook.publish(fakeJob({ fetch: graph.fetch, state: { postId: 'acct_1' } }).job)).toMatchObject({ kind: 'published', url: PERMALINK })
    expect(graph.sent()).toEqual(['GET acct_1'])
  })
})

describe('video', () => {
  const status = (video_status: string, extra: object = {}) => (call: Call) => (call.params.fields === 'status' ? { status: { video_status, ...extra } } : undefined)
  const media = [video('clip')]

  it('sends once, waits for processing, then reports the post', async () => {
    const processing = page(status('processing'))
    const first = fakeJob({ fetch: processing.fetch, media })
    const waiting = await facebook.publish(first.job)
    expect(processing.sent()).toEqual(['POST acct/videos', 'GET video-1'])
    expect(processing.calls[0]!.params).toMatchObject({ file_url: media[0]!.publicUrl, description: 'Open at 9.' })
    if (waiting.kind !== 'pending') throw new Error('Expected to wait.')

    const ready = page((call) => {
      if (call.params.fields === 'post_id') return { post_id: '77' }
      if (call.params.fields === 'permalink_url') return { permalink_url: '/northside/videos/video-1/' }
      return status('ready')(call)
    })
    expect(await facebook.publish(fakeJob({ fetch: ready.fetch, media, state: waiting.state }).job)).toEqual({
      kind: 'published',
      externalId: 'acct_77',
      url: 'https://www.facebook.com/northside/videos/video-1/',
    })
    expect(ready.sent()).not.toContain('POST acct/videos')
  })

  it('reports a video Facebook could not process', async () => {
    const graph = page(status('error', { processing_phase: { error: { message: 'Resolution too low.' } } }))
    const error = await failure(facebook.publish(fakeJob({ fetch: graph.fetch, media }).job))
    expect(error).toMatchObject({ code: 'media', delivered: 'no', message: 'Facebook could not process the video: Resolution too low. Replace the file, then retry.' })
  })
})

describe('rules', () => {
  const draft = (extra: Partial<DraftMedia>): DraftMedia => ({ kind: 'image', mime: 'image/png', filename: 'a.png', bytes: 500_000, width: 10, height: 10, durationMs: null, ready: true, ...extra })
  const levels = (media: DraftMedia[]) => validateTarget({ platform: 'facebook', text: '', media, options: {} }).map((issue) => issue.level)

  it('allows images up to 10 MB and warns about a large PNG', () => {
    expect(levels([draft({})])).toEqual([])
    expect(levels([draft({ bytes: 9_000_000 })])).toEqual(['warning'])
    expect(levels([draft({ bytes: 9_000_000, mime: 'image/jpeg' })])).toEqual([])
    expect(levels([draft({ bytes: 11_000_000, mime: 'image/jpeg' })])).toEqual(['error'])
  })
})
