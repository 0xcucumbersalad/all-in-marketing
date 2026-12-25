import { describe, expect, it } from 'vitest'
import type { Channel, Media } from '@shared/contract'
import type { PlatformId } from '@shared/platforms'
import { blockers, changeTarget, checkTargets, costOf, emptyDraft, fingerprint, groupChannels, moveMedia, pick, toSaveInput, totalCost, unpick } from '@/components/composer/draft'
import { fitsUntil, splitText, truncateAt } from '@/components/composer/text'
import { quickPicks, readSuggestedTime, startingTime } from '@/components/composer/times'

const channel = (id: string, platform: PlatformId, extra: Partial<Channel> = {}): Channel => ({
  id,
  platform,
  handle: `@${id}`,
  displayName: 'Northside Cycles',
  avatarUrl: null,
  isDemo: false,
  status: 'active',
  statusReason: null,
  tokenExpiresAt: null,
  createdAt: 1,
  ...extra,
})
const x = channel('x1', 'x')
const instagram = channel('ig1', 'instagram')
const bluesky = channel('b1', 'bluesky')

describe('draft to SavePostInput', () => {
  it('sends the shared text once and own text only for the accounts that have it', () => {
    let draft = pick({ ...emptyDraft(), body: 'Shared' }, [x, bluesky], 'pt')
    draft = changeTarget(draft, 'x1', { bodyOverride: 'Only X' })
    expect(toSaveInput(draft)).toEqual({
      body: 'Shared',
      mediaIds: [],
      targets: [
        { channelId: 'x1', bodyOverride: 'Only X', options: {} },
        { channelId: 'b1', bodyOverride: null, options: { blueskyLanguage: 'pt' } },
      ],
    })
  })

  it('leaves out accounts taken off the post, and brings their text back when picked again', () => {
    const picked = changeTarget(pick(emptyDraft(), [x, bluesky], 'en'), 'x1', { bodyOverride: 'Only X' })
    const without = unpick(picked, ['x1'])
    expect(toSaveInput(without).targets.map((target) => target.channelId)).toEqual(['b1'])
    expect(pick(without, [x], 'en').targets.at(-1)).toMatchObject({ channelId: 'x1', bodyOverride: 'Only X' })
    expect(pick(without, [x], 'en').shelved).toEqual([])
  })

  it('sees two inputs as the same whatever order the accounts are in', () => {
    const one = toSaveInput(pick(emptyDraft(), [x, bluesky], 'en'))
    expect(fingerprint({ ...one, targets: one.targets.toReversed() })).toBe(fingerprint(one))
    expect(fingerprint({ ...one, body: 'Other' })).not.toBe(fingerprint(one))
  })

  it('moves media without losing any', () => {
    const media = ['a', 'b', 'c'].map((id) => ({ id }) as Media)
    expect(moveMedia(media, 0, 2).map((item) => item.id)).toEqual(['b', 'c', 'a'])
    expect(moveMedia(media, 2, 0).map((item) => item.id)).toEqual(['c', 'a', 'b'])
    expect(moveMedia(media, 0, 3)).toBe(media)
  })
})

describe('what stops a post', () => {
  const none = { active: 0, failed: 0 }
  const problems = (draft: ReturnType<typeof emptyDraft>, channels: Channel[]) => blockers(draft, checkTargets(draft, channels), none)

  it('asks for text and accounts before anything else', () => {
    expect(problems(emptyDraft(), []).map((item) => item.part)).toEqual(['text', 'accounts'])
    expect(problems(pick(emptyDraft(), [instagram], 'en'), [instagram]).map((item) => item.part)).toEqual(['text'])
  })

  it('checks each account against its own text', () => {
    const draft = pick({ ...emptyDraft(), body: 'a'.repeat(290) }, [x, bluesky], 'en')
    expect(problems(draft, [x, bluesky])).toEqual([{ part: { channelId: 'x1' }, message: "10 characters over the 280 that X allows." }])
    expect(problems(changeTarget(draft, 'x1', { bodyOverride: 'Short' }), [x, bluesky])).toEqual([])
  })

  it('names accounts that cannot publish', () => {
    const draft = pick({ ...emptyDraft(), body: 'Hi' }, [x, bluesky], 'en')
    const found = problems(draft, [{ ...x, status: 'needs_reconnect' }])
    expect(found.map((item) => item.part)).toEqual([{ channelId: 'x1' }, { channelId: 'b1' }])
  })

  it('waits for uploads', () => {
    const draft = pick({ ...emptyDraft(), body: 'Hi' }, [x], 'en')
    expect(blockers(draft, checkTargets(draft, [x]), { active: 2, failed: 1 }).map((item) => item.part)).toEqual(['media', 'media'])
  })
})

describe('accounts and cost', () => {
  it('groups accounts that share a name and lists the rest after them', () => {
    const other = channel('w1', 'instagram', { displayName: 'Workshop' })
    expect(groupChannels([other, instagram, x]).map((group) => [group.name, group.channels.map((item) => item.id)])).toEqual([
      ['Northside Cycles', ['x1', 'ig1']],
      ['Other accounts', ['w1']],
    ])
    expect(groupChannels([other, x])).toMatchObject([{ name: null }])
  })

  it('charges more for a link, and nothing for demo accounts', () => {
    expect(costOf('x', 'Hi')).toEqual({ usd: 0.015, link: { included: false, otherwise: 0.2 } })
    expect(costOf('x', 'See https://example.com')).toEqual({ usd: 0.2, link: { included: true, otherwise: 0.015 } })
    // X does not link addresses with an ending that does not exist, so it charges nothing extra.
    expect(costOf('x', 'See https://a.example')).toEqual({ usd: 0.015, link: { included: false, otherwise: 0.2 } })
    expect(costOf('bluesky', 'Hi')).toBeNull()
    const draft = pick({ ...emptyDraft(), body: 'Hi' }, [x, bluesky], 'en')
    expect(totalCost(draft, [x, bluesky])).toBe(0.015)
    expect(totalCost(draft, [{ ...x, isDemo: true }, bluesky])).toBe(0)
  })
})

describe('text', () => {
  it('finds where the text stops fitting', () => {
    expect(fitsUntil('x', 'a'.repeat(280))).toBe(280)
    expect(fitsUntil('x', 'a'.repeat(300))).toBe(280)
    // Emoji count as 2 on X and are never cut in half.
    expect(fitsUntil('x', `${'a'.repeat(279)}👩‍🔧 tail`)).toBe(279)
    expect(fitsUntil('bluesky', `${'a'.repeat(299)}👩‍🔧`)).toBe(299 + '👩‍🔧'.length)
  })

  it('does not cut a link in half', () => {
    const text = `${'a'.repeat(269)} https://example.com/page`
    expect(fitsUntil('x', text)).toBe(270)
  })

  it('splits out links, hashtags and mentions without losing characters', () => {
    const text = 'Hi @sam.b, see https://a.example/x#top. #bikes, mail a@b.example'
    const parts = splitText(text)
    expect(parts.map((part) => part.value).join('')).toBe(text)
    expect(parts.filter((part) => part.kind !== 'plain').map((part) => [part.kind, part.value])).toEqual([
      ['mention', '@sam.b'],
      ['link', 'https://a.example/x#top'],
      ['hashtag', '#bikes'],
    ])
  })

  it('folds long captions at a word', () => {
    expect(truncateAt('short', { chars: 125, lines: 2 })).toBeNull()
    expect(truncateAt('one two three four', { chars: 10, lines: 2 })).toBe('one two')
    expect(truncateAt('a\nb\nc', { chars: 125, lines: 2 })).toBe('a\nb')
  })
})

describe('quick picks', () => {
  const labels = (now: Date) => quickPicks(now).map((item) => item.label)

  it('offers later today, tomorrow and Monday on an ordinary day', () => {
    const now = new Date(2026, 11, 23, 10, 30) // Wednesday
    expect(labels(now)).toEqual(['Later today at 12:00 pm', 'Tomorrow at 9:00 am', 'Monday at 9:00 am'])
    expect(new Date(quickPicks(now)[2]!.at)).toEqual(new Date(2026, 11, 28, 9))
  })

  it('drops later today in the evening', () => {
    expect(labels(new Date(2026, 11, 23, 19, 30))).toEqual(['Tomorrow at 9:00 am', 'Monday at 9:00 am'])
  })

  it('does not offer Monday twice on a Sunday, and means the next one on a Monday', () => {
    expect(labels(new Date(2026, 11, 27, 21, 0))).toEqual(['Tomorrow at 9:00 am'])
    const monday = new Date(2026, 11, 28, 8, 0)
    expect(quickPicks(monday).at(-1)).toEqual({ label: 'Next Monday at 9:00 am', at: new Date(2027, 0, 4, 9).getTime() })
  })

  it('is always in the future', () => {
    for (let hour = 0; hour < 24 * 8; hour++) {
      const now = new Date(2026, 11, 21, hour, 59, 59)
      expect(quickPicks(now).every((item) => item.at > now.getTime())).toBe(true)
    }
  })

  it('starts from the first time that is still ahead', () => {
    const now = new Date(2026, 11, 23, 10)
    expect(startingTime(now, 5, null, now.getTime() + 1)).toBe(now.getTime() + 1)
    expect(startingTime(now, 5)).toBe(new Date(2026, 11, 24, 9).getTime())
    expect(readSuggestedTime('nonsense', 0)).toBeNull()
    expect(readSuggestedTime('10', 20)).toBeNull()
    expect(readSuggestedTime('30', 20)).toBe(30)
  })
})
