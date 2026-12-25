import { describe, expect, it } from 'vitest'
import type { DraftMedia } from '../src/shared/contract'
import { threads } from '../src/shared/platforms/threads'
import { hasErrors, validateTarget } from '../src/shared/validate'

const file = (over: Partial<DraftMedia> = {}): DraftMedia => ({
  kind: 'image',
  mime: 'image/jpeg',
  filename: 'shop.jpg',
  bytes: 200_000,
  width: 1080,
  height: 1350,
  durationMs: null,
  ready: true,
  ...over,
})
const check = (text: string, media: DraftMedia[] = []) => validateTarget({ platform: 'threads', text, media, options: {} })
const links = (n: number) => Array.from({ length: n }, (_, i) => `https://example.com/${i}`).join(' ')

describe('counting', () => {
  it.each([
    ['Zürich, 東京', 10],
    ['🚲', 4],
    ['👩🏽‍🔧', 15],
    ['👨‍👩‍👧‍👦', 25],
    ['🇧🇷', 8],
    ['1️⃣', 7],
    ['Ride 🚲 on', 12],
  ])('%s is %i', (text, expected) => expect(threads.countChars(text)).toBe(expected))

  it('blocks a post that only emoji bytes push over 500', () => {
    expect(hasErrors(check('a'.repeat(496) + '🚲'))).toBe(false)
    expect(hasErrors(check('a'.repeat(497) + '🚲'))).toBe(true)
  })
})

describe('links', () => {
  it('allows 5 different links and no more', () => {
    expect(hasErrors(check(links(5)))).toBe(false)
    expect(hasErrors(check(links(6)))).toBe(true)
  })

  it('counts a repeated link once', () => expect(hasErrors(check(`${links(5)} ${links(5)}`))).toBe(false))

  it('counts www. addresses, as the docs do', () => expect(hasErrors(check(`${links(5)} www.example.org`))).toBe(true))
})

describe('media', () => {
  it('allows 20 items, images and videos together', () => {
    const video = file({ kind: 'video', mime: 'video/mp4', filename: 'a.mp4', durationMs: 10_000 })
    expect(hasErrors(check('', [...Array<DraftMedia>(12).fill(file()), ...Array<DraftMedia>(8).fill(video)]))).toBe(false)
    expect(hasErrors(check('', [...Array<DraftMedia>(12).fill(file()), ...Array<DraftMedia>(9).fill(video)]))).toBe(true)
  })

  it.each([
    ['WebP', file({ mime: 'image/webp' })],
    ['an image over 8 MB', file({ bytes: 8_000_001 })],
    ['an image wider than 10:1', file({ width: 2200, height: 200 })],
    ['a video over 5 minutes', file({ kind: 'video', mime: 'video/mp4', durationMs: 300_001 })],
    ['a 4K video', file({ kind: 'video', mime: 'video/mp4', width: 3840, height: 2160, durationMs: 9_000 })],
  ])('refuses %s', (_, media) => expect(hasErrors(check('', [media]))).toBe(true))

  it('accepts a tall phone video', () => {
    expect(check('', [file({ kind: 'video', mime: 'video/quicktime', width: 1080, height: 1920, durationMs: 60_000 })])).toEqual([])
  })
})
