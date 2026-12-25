import { describe, expect, it } from 'vitest'
import type { DraftMedia } from '../src/shared/contract'
import { x } from '../src/shared/platforms/x'

// Expected lengths come from twitter-text's own conformance suite where it has the case:
// https://github.com/twitter/twitter-text/blob/master/conformance/validate.yml
describe('countChars', () => {
  it.each([
    ['plain text', 'Hello, world', 12],
    ['a link', 'Hi http://test.co', 26],
    ['a long link', `See https://example.com/${'a'.repeat(200)}?q=1 now`, 31],
    ['a link without https', 'Book at northlane.bike/service today', 37],
    ['punctuation after a link', '(https://example.com/a).', 26],
    ['Japanese right after a link', 'https://example.com/aです', 27],
    ['two links', 'example.com and example.org', 51],
    ['a file name, which is not a link', 'Node.js 24', 10],
    ['an email address, which is not a link', 'hi@example.com', 14],
    ['an address X does not link', 'https://intranet/a', 18],
    ['accents, composed and not', 'caf\u00e9 cafe\u0301', 9],
    ['Cyrillic and Arabic', 'Привет سلام', 11],
    ['Chinese', '故人西辞黄鹤楼', 14],
    ['Korean', '안녕하세요', 10],
    ['curly quotes and dashes', '“a” – ‘b’', 9],
    ['an ellipsis, which counts double', 'wait…', 6],
    ['simple emoji', '😷👾😡🔥💩', 10],
    ['skin tones and joined emoji', '🙋🏽👨‍🎤', 4],
    ['a family', 'H🐱☺👨‍👩‍👧‍👦', 7],
    ['flags', '🇧🇷🇵🇹', 4],
    ['keycaps', '1️⃣2⃣', 4],
    ['© and ®, which are text until styled as emoji', '©®', 2],
    ['a styled ©️', '©️', 2],
  ])('%s', (_name, text, expected) => {
    expect(x.countChars(text)).toBe(expected)
  })
})

describe('costUsd', () => {
  it('charges more for a post with a link, with or without https', () => {
    expect(x.costUsd!({ text: 'Open till six' })).toBe(0.015)
    expect(x.costUsd!({ text: 'Book at https://northlane.bike' })).toBe(0.2)
    expect(x.costUsd!({ text: 'Book at northlane.bike' })).toBe(0.2)
  })
})

describe('extraIssues', () => {
  const video = (over: Partial<DraftMedia>): DraftMedia => ({ kind: 'video', mime: 'video/mp4', filename: 'tour.mp4', bytes: 1000, width: 1280, height: 720, durationMs: 9000, ready: true, ...over })
  const messages = (over: Partial<DraftMedia>) => x.extraIssues!({ text: '', media: [video(over)], options: {} }).map((issue) => issue.message)

  it('catches videos that X refuses for length or shape', () => {
    expect(messages({})).toEqual([])
    expect(messages({ width: null, height: null, durationMs: null })).toEqual([])
    expect(messages({ durationMs: 400 })).toEqual([expect.stringContaining('too short')])
    expect(messages({ width: 400, height: 1300 })).toEqual([expect.stringContaining('too tall')])
  })
})
