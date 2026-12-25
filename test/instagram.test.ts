import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DraftMedia } from '../src/shared/contract'
import { validateTarget } from '../src/shared/validate'
import { instagram } from '../src/worker/platforms/instagram'
import type { PublishResult } from '../src/worker/platforms/types'
import { type Call, env, failure, fakeGraph, fakeJob, graphError, image, video } from './meta-fake'

vi.spyOn(console, 'warn').mockImplementation(() => {})
const NOW = Date.UTC(2026, 11, 25, 12)
beforeEach(() => void vi.useFakeTimers({ now: NOW, toFake: ['Date'] }))
afterEach(() => void vi.useRealTimers())

type Status = 'IN_PROGRESS' | 'FINISHED' | 'PUBLISHED' | 'EXPIRED' | 'ERROR'

/** An Instagram account whose containers have the statuses in `status`, or FINISHED. */
function account(overrides: (call: Call) => object | undefined = () => undefined) {
  const status: Record<string, Status | { status_code: Status; status: string }> = {}
  let containers = 0
  const graph = fakeGraph((call) => {
    const override = overrides(call)
    if (override) return override
    if (call.method === 'POST' && call.path === 'acct/media') return { id: `c${++containers}` }
    if (call.path === 'acct/media_publish') return { id: 'media-1' }
    if (call.path === 'media-1') return { permalink: 'https://www.instagram.com/p/1/' }
    if (/^c\d+$/.test(call.path)) {
      const answer = status[call.path] ?? 'FINISHED'
      return typeof answer === 'string' ? { status_code: answer } : answer
    }
    return graphError({ code: 100 })
  })
  return { ...graph, status }
}

const PUBLISHED = { kind: 'published', externalId: 'media-1', url: 'https://www.instagram.com/p/1/' }

function pending(result: PublishResult) {
  if (result.kind !== 'pending') throw new Error('Expected to wait.')
  // Through JSON, because the database stores it that way.
  return { ...result, state: JSON.parse(JSON.stringify(result.state)) as Record<string, unknown> }
}

describe('request shapes', () => {
  it('publishes one image with alt text', async () => {
    const graph = account()
    const { job } = fakeJob({ fetch: graph.fetch, media: [image('a', { alt: 'x'.repeat(1200) })] })
    expect(await instagram.publish(job)).toEqual(PUBLISHED)
    expect(graph.sent()).toEqual(['POST acct/media', 'GET c1', 'POST acct/media_publish', 'GET media-1'])
    const { appsecret_proof, ...params } = graph.calls[0]!.params
    expect(appsecret_proof).toBeTruthy()
    expect(params).toEqual({ image_url: 'https://runsheet.example/m/a.jpg', caption: 'Open at 9.', alt_text: 'x'.repeat(1000) })
    expect(graph.calls[2]!.params.creation_id).toBe('c1')
  })

  it.each([
    [undefined, 'true'],
    [true, 'true'],
    [false, 'false'],
  ])('publishes a lone video as a reel, sharing to feed: %s', async (instagramShareReelToFeed, expected) => {
    const graph = account()
    await instagram.publish(fakeJob({ fetch: graph.fetch, media: [video('clip')], options: { instagramShareReelToFeed } }).job)
    expect(graph.calls[0]!.params).toMatchObject({ media_type: 'REELS', video_url: 'https://runsheet.example/m/clip.mp4', caption: 'Open at 9.', share_to_feed: expected })
  })

  it('publishes a carousel in order, with the caption only on the carousel', async () => {
    const graph = account()
    await instagram.publish(fakeJob({ fetch: graph.fetch, media: [image('a', { alt: 'A' }), video('b')] }).job)
    const created = graph.calls.filter((call) => call.path === 'acct/media').map(({ params: { appsecret_proof, ...params } }) => params)
    expect(created).toEqual([
      { image_url: 'https://runsheet.example/m/a.jpg', alt_text: 'A', is_carousel_item: 'true' },
      { media_type: 'VIDEO', video_url: 'https://runsheet.example/m/b.mp4', is_carousel_item: 'true' },
      { media_type: 'CAROUSEL', children: 'c1,c2', caption: 'Open at 9.' },
    ])
    expect(graph.calls.find((call) => call.path === 'acct/media_publish')!.params.creation_id).toBe('c3')
  })

  it('refuses before calling Meta when the app is not on the internet', async () => {
    const graph = account()
    const error = await failure(instagram.publish(fakeJob({ fetch: graph.fetch, media: [image('a')], env: { ...env, PUBLIC_URL: 'http://localhost:5180' } }).job))
    expect(error).toMatchObject({ code: 'media', retryable: false })
    expect(error.message).toContain('downloads images and videos from the internet')
    expect(graph.calls).toEqual([])
  })
})

describe('resuming', () => {
  const media = [image('a'), video('b')]

  it('continues with the item that was not created yet', async () => {
    let fail = true
    const graph = account((call) => (fail && call.params.video_url ? new TypeError('network') : undefined))
    const first = fakeJob({ fetch: graph.fetch, media })
    expect((await failure(instagram.publish(first.job))).retryable).toBe(true)

    fail = false
    graph.calls.length = 0
    expect(await instagram.publish(fakeJob({ fetch: graph.fetch, media, state: first.last() }).job)).toEqual(PUBLISHED)
    expect(graph.calls.filter((call) => call.params.image_url)).toEqual([])
    expect(graph.calls.find((call) => call.params.children)!.params.children).toBe('c1,c2')
  })

  it('waits for the items, then for the carousel, creating nothing twice', async () => {
    const graph = account()
    graph.status.c2 = 'IN_PROGRESS'
    const first = pending(await instagram.publish(fakeJob({ fetch: graph.fetch, media }).job))
    expect(first.retryInSeconds).toBe(15)
    expect(graph.sent()).not.toContain('POST acct/media_publish')

    graph.status.c2 = 'FINISHED'
    graph.status.c3 = 'IN_PROGRESS'
    graph.calls.length = 0
    const second = pending(await instagram.publish(fakeJob({ fetch: graph.fetch, media, state: first.state }).job))
    expect(graph.sent()).toEqual(['GET c2', 'POST acct/media', 'GET c3'])
    expect(second.retryInSeconds).toBe(30)

    graph.status.c3 = 'FINISHED'
    graph.calls.length = 0
    expect(await instagram.publish(fakeJob({ fetch: graph.fetch, media, state: second.state }).job)).toEqual(PUBLISHED)
    expect(graph.sent()).toEqual(['GET c3', 'POST acct/media_publish', 'GET media-1'])
  })

  it('stops waiting after about half an hour', async () => {
    const graph = account()
    graph.status.c1 = 'IN_PROGRESS'
    let state: Record<string, unknown> | null = null
    let seconds = 0
    const poll = async () => {
      const result = pending(await instagram.publish(fakeJob({ fetch: graph.fetch, media: [video('b')], state }).job))
      state = result.state
      seconds += result.retryInSeconds
    }
    for (let i = 0; i < 30; i++) await poll()
    expect((await failure(poll())).code).toBe('media')
    expect(seconds / 60).toBeGreaterThan(25)
    expect(graph.sent().filter((call) => call === 'POST acct/media')).toHaveLength(1)
  })

  it('makes new containers for expired ones, and for edited text', async () => {
    const graph = account()
    graph.status.c1 = 'IN_PROGRESS'
    const waiting = pending(await instagram.publish(fakeJob({ fetch: graph.fetch, media: [image('a')] }).job))
    const edited = fakeJob({ fetch: graph.fetch, media: [image('a')], text: 'Open at 10.', state: waiting.state })
    await instagram.publish(edited.job)
    expect(graph.calls.find((call) => call.path === 'acct/media_publish')!.params.creation_id).toBe('c2')

    graph.status.c1 = 'EXPIRED'
    const expired = pending(await instagram.publish(fakeJob({ fetch: graph.fetch, media: [image('a')], state: waiting.state }).job))
    expect(expired.state).toEqual({})
  })

  it('names the file that failed and drops the dead containers', async () => {
    const graph = account()
    graph.status.c2 = { status_code: 'ERROR', status: 'Error: Media upload has failed with error code 2207026' }
    const { job, last } = fakeJob({ fetch: graph.fetch, media })
    const error = await failure(instagram.publish(job))
    expect(error).toMatchObject({ code: 'media', retryable: false })
    expect(error.message).toMatch(/^b\.mp4: Instagram could not use the media/)
    expect(last()).toEqual({})
  })
})

describe('never posting twice', () => {
  const media = [image('a')]
  const publishCalls = (graph: { sent(): string[] }) => graph.sent().filter((call) => call === 'POST acct/media_publish').length

  /** Runs a post whose media_publish call drops, and returns where that leaves it. */
  async function dropped(graph: ReturnType<typeof account>) {
    const { job } = fakeJob({ fetch: graph.fetch, media })
    return pending(await instagram.publish(job)).state
  }
  const dropping = () => {
    let drop = true
    const graph = account((call) => {
      if (call.path === 'acct/media_publish' && drop) return new TypeError('network')
      if (call.method === 'GET' && call.path === 'acct/media') {
        return {
          data: [
            { id: 'other', caption: 'Something else', permalink: 'https://www.instagram.com/p/0/', timestamp: new Date(NOW).toISOString() },
            { id: 'media-9', caption: 'Open at 9.', permalink: 'https://www.instagram.com/p/9/', timestamp: new Date(NOW + 2_000).toISOString().replace('.000Z', '+0000') },
            { id: 'older', caption: 'Open at 9.', permalink: 'https://www.instagram.com/p/8/', timestamp: '2026-12-01T09:00:00+0000' },
          ],
        }
      }
      return undefined
    })
    return { graph, recover: () => (drop = false) }
  }

  it('saves that it is about to publish before it does', async () => {
    const seen: unknown[] = []
    const { job, last } = fakeJob({ fetch: account((call) => void (call.path === 'acct/media_publish' && seen.push(last()))).fetch, media })
    await instagram.publish(job)
    expect(seen).toEqual([expect.objectContaining({ calledAt: NOW, calls: 1 })])
  })

  it('finds the post when the dropped call did publish', async () => {
    const { graph } = dropping()
    const state = await dropped(graph)
    graph.status.c1 = 'PUBLISHED'
    expect(await instagram.publish(fakeJob({ fetch: graph.fetch, media, state }).job)).toEqual({ kind: 'published', externalId: 'media-9', url: 'https://www.instagram.com/p/9/' })
    expect(publishCalls(graph)).toBe(1)
  })

  it('checks first after a crash, when only the saved state is left', async () => {
    const { graph } = dropping()
    const first = fakeJob({ fetch: graph.fetch, media })
    await instagram.publish(first.job)
    graph.status.c1 = 'PUBLISHED'
    expect(await instagram.publish(fakeJob({ fetch: graph.fetch, media, state: first.last() }).job)).toMatchObject({ kind: 'published' })
    expect(publishCalls(graph)).toBe(1)
  })

  it('sends the same container again only after Instagram has repeatedly said it is unpublished', async () => {
    const { graph, recover } = dropping()
    let state = await dropped(graph)
    recover()
    let checks = 0
    for (;;) {
      const result = await instagram.publish(fakeJob({ fetch: graph.fetch, media, state }).job)
      if (result.kind === 'published') break
      state = pending(result).state
      expect(publishCalls(graph)).toBe(1)
      checks++
    }
    expect(checks).toBe(2)
    expect(publishCalls(graph)).toBe(2)
    expect(graph.sent().filter((call) => call === 'POST acct/media')).toHaveLength(1)
  })

  it('asks a person when Instagram never gives a clear answer', async () => {
    const { graph } = dropping()
    let state: Record<string, unknown> = await dropped(graph)
    graph.status.c1 = 'IN_PROGRESS'
    const check = async () => void (state = pending(await instagram.publish(fakeJob({ fetch: graph.fetch, media, state }).job)).state)
    for (let i = 0; i < 4; i++) await check()
    expect(await failure(check())).toMatchObject({ code: 'connection_lost', delivered: 'maybe' })
    expect(publishCalls(graph)).toBe(1)
  })

  it('does not fail, or send again, when the check itself fails', async () => {
    const { graph } = dropping()
    const state = await dropped(graph)
    const offline = account(() => graphError({ code: 190 }))
    const result = pending(await instagram.publish(fakeJob({ fetch: offline.fetch, media, state }).job))
    expect(result.state).toMatchObject({ calledAt: NOW })
    expect(publishCalls(offline)).toBe(0)
  })

  it('finishes from the media id when the last run stopped after publishing', async () => {
    const graph = account()
    const first = fakeJob({ fetch: graph.fetch, media })
    await instagram.publish(first.job)
    graph.calls.length = 0
    expect(await instagram.publish(fakeJob({ fetch: graph.fetch, media, state: first.last() }).job)).toEqual(PUBLISHED)
    expect(graph.sent()).toEqual(['GET media-1'])
  })

  it('clears the marker on a clear refusal but keeps the container, so a retry publishes it', async () => {
    let limited = true
    const graph = account((call) => (limited && call.path === 'acct/media_publish' ? graphError({ code: 80002 }, 429) : undefined))
    const first = fakeJob({ fetch: graph.fetch, media })
    expect(await failure(instagram.publish(first.job))).toMatchObject({ code: 'rate_limited', delivered: 'no', retryable: true })
    expect(first.last()).not.toHaveProperty('calledAt')

    limited = false
    graph.calls.length = 0
    expect(await instagram.publish(fakeJob({ fetch: graph.fetch, media, state: first.last() }).job)).toEqual(PUBLISHED)
    expect(graph.sent()).toEqual(['POST acct/media_publish', 'GET media-1'])
  })
})

describe('publishing limit', () => {
  const limited = (quota: (since: number | undefined) => object) =>
    account((call) => {
      if (call.path === 'acct/media_publish') return graphError({ code: 9, error_subcode: 2207042 })
      if (call.path === 'acct/content_publishing_limit') return quota(call.params.since ? Number(call.params.since) : undefined)
      return undefined
    })

  it('says when the next post can go out', async () => {
    // 100 posts, the oldest of them sent at 18:00 yesterday, so a place opens at 18:00 today.
    const oldest = Date.UTC(2026, 11, 24, 18) / 1000
    const graph = limited((since) => ({ data: [{ quota_usage: since && since > oldest ? 99 : 100, config: { quota_total: 100, quota_duration: 86_400 } }] }))
    const error = await failure(instagram.publish(fakeJob({ fetch: graph.fetch, media: [image('a')] }).job))
    expect(error).toMatchObject({ code: 'rate_limited', retryable: true, delivered: 'no' })
    expect(error.retryAfterSeconds).toBeGreaterThanOrEqual(6 * 3600)
    expect(error.retryAfterSeconds).toBeLessThan(6.5 * 3600)
    expect(error.message).toMatch(/^This account has used all 100 posts .* after 25 December at 18:\d\d UTC\.$/)
  })

  it('still reports the limit when the usage cannot be read', async () => {
    const error = await failure(instagram.publish(fakeJob({ fetch: limited(() => graphError({ code: 10 })).fetch, media: [image('a')] }).job))
    expect(error).toMatchObject({ code: 'rate_limited', retryAfterSeconds: 3600 })
  })
})

describe('rules', () => {
  const draft = (extra: Partial<DraftMedia> = {}): DraftMedia => ({ kind: 'image', mime: 'image/jpeg', filename: 'a.jpg', bytes: 1000, width: 1080, height: 1080, durationMs: null, ready: true, ...extra })
  const clip = (extra: Partial<DraftMedia> = {}) => draft({ kind: 'video', mime: 'video/mp4', filename: 'a.mp4', width: 1080, height: 1920, durationMs: 10_000, ...extra })
  const check = (media: DraftMedia[], text = '') => validateTarget({ platform: 'instagram', text, media, options: {} }).map((issue) => issue.level)

  it('allows 20 items in a carousel', () => {
    expect(check(Array(20).fill(draft()))).toEqual([])
    expect(check(Array(21).fill(draft()))).toEqual(['error'])
    expect(check([...Array(11).fill(draft()), ...Array(10).fill(clip())])).toEqual(['error'])
  })

  it('checks shape, length and width', () => {
    expect(check([draft({ height: 1350 })])).toEqual([])
    expect(check([draft({ height: 1440 })])).toEqual(['error'])
    expect(check([draft({ width: 1910, height: 1000 })])).toEqual([])
    expect(check([clip({ durationMs: 2_000 })])).toEqual(['error'])
    expect(check([clip({ width: 3840, height: 2160 })])).toEqual(['error'])
  })

  it('warns when a carousel will be cropped', () => {
    expect(check([draft(), draft({ height: 1350 })])).toEqual(['warning'])
  })

  it('allows 30 hashtags and 20 mentions', () => {
    const many = (sign: string, n: number) => Array.from({ length: n }, (_, i) => `${sign}name${i}`).join(' ')
    expect(check([draft()], `${many('#', 30)} ${many('@', 20)} me@shop.example`)).toEqual([])
    expect(check([draft()], many('#', 31))).toEqual(['error'])
    expect(check([draft()], many('@', 21))).toEqual(['error'])
  })
})
