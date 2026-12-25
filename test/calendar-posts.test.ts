import { describe, expect, it } from 'vitest'
import type { Channel, Post, PostStatus, TargetStatus } from '@shared/contract'
import { noteOf, placeInList, pollDelay, toneOf } from '@/components/calendar/posts'

const channels = new Map<string, Channel>(
  (['facebook', 'x', 'threads'] as const).map((platform) => [
    platform,
    { id: platform, platform, handle: platform, displayName: platform, avatarUrl: null, isDemo: true, status: 'active', statusReason: null, tokenExpiresAt: null, createdAt: 0 },
  ]),
)
const makePost = (id: string, status: PostStatus, scheduledAt: number | null, targets: [string, TargetStatus][] = []): Post => ({
  id,
  body: id,
  status,
  scheduledAt,
  media: [],
  createdAt: 0,
  updatedAt: 0,
  targets: targets.map(([channelId, targetStatus]) => ({
    id: `${id}-${channelId}`,
    channelId,
    bodyOverride: null,
    options: {},
    status: targetStatus,
    attempts: 0,
    nextRunAt: null,
    externalUrl: null,
    errorCode: null,
    errorMessage: null,
    publishedAt: null,
  })),
})

describe('state of a post', () => {
  it('tells a failure from something to check, and puts the failure first', () => {
    const unsure = makePost('a', 'attention', 1, [['facebook', 'published'], ['threads', 'unknown']])
    expect([toneOf(unsure), noteOf(unsure, channels)]).toEqual(['check', 'Check Threads'])
    const both = makePost('b', 'attention', 1, [['x', 'failed'], ['threads', 'unknown']])
    expect([toneOf(both), noteOf(both, channels)]).toEqual(['failed', 'Failed on X'])
    const two = makePost('c', 'attention', 1, [['x', 'failed'], ['facebook', 'failed']])
    expect(noteOf(two, channels)).toBe('Failed on 2 accounts')
    expect(noteOf(makePost('d', 'scheduled', 1), channels)).toBeNull()
  })
})

describe('lists after a change', () => {
  const week = { from: 100, to: 200 }
  const list = [makePost('a', 'scheduled', 110), makePost('b', 'scheduled', 150)]

  it('moves within a list, into it and out of it', () => {
    expect(placeInList(list, week, 'a', makePost('a', 'scheduled', 180)).map((post) => post.id)).toEqual(['b', 'a'])
    expect(placeInList(list, week, 'c', makePost('c', 'scheduled', 120)).map((post) => post.id)).toEqual(['a', 'c', 'b'])
    expect(placeInList(list, week, 'a', makePost('a', 'scheduled', 200)).map((post) => post.id)).toEqual(['b'])
    expect(placeInList(list, week, 'a', null).map((post) => post.id)).toEqual(['b'])
  })

  it('takes a scheduled draft out of the drafts', () => {
    const drafts = [makePost('d', 'draft', null)]
    expect(placeInList(drafts, { status: 'draft' }, 'd', makePost('d', 'scheduled', 150))).toEqual([])
    expect(placeInList([], { status: 'draft' }, 'd', drafts[0]!)).toEqual(drafts)
  })
})

describe('polling', () => {
  const now = 10_000_000
  it('asks often while something goes out or is overdue', () => {
    expect(pollDelay([makePost('a', 'publishing', now)], now)).toBe(10_000)
    expect(pollDelay([makePost('a', 'scheduled', now - 20_000)], now)).toBe(10_000)
  })
  it('asks once a minute otherwise, sooner when a post is about to go out', () => {
    expect(pollDelay([], now)).toBe(60_000)
    expect(pollDelay([makePost('a', 'scheduled', now + 600_000), makePost('b', 'attention', now - 1)], now)).toBe(60_000)
    expect(pollDelay([makePost('a', 'scheduled', now + 20_000)], now)).toBe(23_000)
  })
  it('does not ask often forever for a post nothing picked up', () => {
    expect(pollDelay([makePost('a', 'scheduled', now - 3_600_000)], now)).toBe(60_000)
  })
})
