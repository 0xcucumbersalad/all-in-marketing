import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type Ad, type AdAccount, adTotal, type BoostablePost } from '@shared/contract'
import { COUNTRY_CODES, searchCountries } from '@/components/ads/countries'
import { type AdDraft, accountsFor, adName, blockerFor, checkDraft, draftFrom, newDraft, usablePosts, withDays, withEnd, withPost, withStart } from '@/components/ads/draft'
import { audienceWords, currentStatus, explainTotal, runDates, timeLeft } from '@/components/ads/words'

const originalZone = process.env.TZ
const at = (text: string) => new Date(text).getTime()

beforeEach(() => {
  process.env.TZ = 'America/New_York'
  vi.useFakeTimers({ now: at('2026-12-25T12:00') })
})
afterEach(() => {
  vi.useRealTimers()
  if (originalZone === undefined) delete process.env.TZ
  else process.env.TZ = originalZone
})

const account = (id: string, isDemo: boolean, currency = 'USD'): AdAccount => ({ id, externalId: `act_${id}`, name: id, currency, isDemo })
const post = (targetId: string, isDemo: boolean, text = 'Winter tune-up'): BoostablePost => ({
  targetId,
  text,
  thumbnailUrl: null,
  channel: { id: 'c', handle: 'Shop', displayName: 'Shop', avatarUrl: null, isDemo },
  publishedAt: at('2026-12-21T09:00'),
  externalUrl: null,
})
const ad = (change: Partial<Ad> = {}): Ad => ({
  id: 'ad',
  name: 'Winter',
  account: account('real', false),
  post: post('p', false),
  dailyBudget: 1200,
  startAt: at('2026-12-26T09:00'),
  endAt: at('2027-01-02T09:00'),
  audience: { countries: ['US'], ageMin: 25, ageMax: 60 },
  status: 'paused',
  errorMessage: null,
  createdAt: 0,
  ...change,
})
const filled = (change: Partial<AdDraft> = {}): AdDraft => ({ ...newDraft(Date.now()), targetId: 'p', accountId: 'real', budget: '12', countries: ['US'], ...change })
const check = (draft: AdDraft) => checkDraft(draft, post('p', false), account('real', false), Date.now())

describe('words', () => {
  it('says the audience', () => {
    const say = (countries: string[], ageMin: number, ageMax: number, all = false) => audienceWords({ countries, ageMin, ageMax }, { all })
    expect(say(['US'], 25, 60)).toBe('United States, 25 to 60')
    expect(say(['US', 'CA'], 18, 65)).toBe('United States and Canada, 18 and older')
    expect(say(['US', 'CA', 'MX'], 65, 65)).toBe('United States, Canada and Mexico, 65 and older')
    expect(say(['US', 'CA', 'MX', 'BR'], 30, 30)).toBe('United States, Canada and 2 more, aged 30')
    expect(say(['US', 'CA', 'MX', 'BR'], 30, 64, true)).toBe('United States, Canada, Mexico and Brazil, 30 to 64')
  })

  it('explains the total with the same count of days that made it', () => {
    expect(adTotal(ad())).toBe(8400)
    expect(explainTotal(ad(), 'USD')).toBe('7 days at $12.00')
    expect(explainTotal(ad({ endAt: at('2026-12-27T09:00') }), 'USD')).toBe('1 day at $12.00')
    const partial = ad({ endAt: at('2027-01-02T18:00') })
    expect(adTotal(partial)).toBe(9600)
    expect(explainTotal(partial, 'USD')).toBe('8 days at $12.00, counting the last part of a day as a whole one')
  })

  it('says what is left of the run', () => {
    const now = Date.now()
    expect(timeLeft(ad({ status: 'active', startAt: at('2026-12-22T08:00'), endAt: at('2027-01-03T08:00') }), now)).toBe('9 days left')
    expect(timeLeft(ad({ status: 'active', startAt: at('2026-12-22T08:00'), endAt: at('2026-12-25T17:30') }), now)).toBe('5 hours left')
    expect(timeLeft(ad({ status: 'active' }), now)).toBe('Starts in 21 hours')
    expect(timeLeft(ad(), now)).toBe('Runs 7 days')
    expect(timeLeft(ad({ status: 'failed' }), now)).toBeNull()
    expect(runDates(ad({ startAt: at('2026-12-20T08:00'), endAt: at('2026-12-26T08:00') }))).toBe('Sun 20 Dec to tomorrow')
    expect(runDates(ad())).toBe('Tomorrow to Sat 2 Jan')
  })

  it('calls an ad past its end over, even before the server does', () => {
    expect(currentStatus(ad({ status: 'active', endAt: Date.now() }), Date.now())).toBe('ended')
    expect(currentStatus(ad({ status: 'failed', endAt: 1 }), Date.now())).toBe('failed')
  })
})

describe('countries', () => {
  it('has all 249, each with a name', () => {
    expect(new Set(COUNTRY_CODES).size).toBe(249)
    expect(searchCountries('').every(({ code, name }) => name !== code)).toBe(true)
  })
  it.each([
    ['us', 'US'],
    ['uk', 'GB'],
    ['germ', 'DE'],
    ['cote d’ivoire', 'CI'],
    ['turkey', 'TR'],
    ['kingdom', 'GB'],
    ['south korea', 'KR'],
    ['são', 'ST'],
  ])('finds %s first', (query, code) => expect(searchCountries(query)[0]?.code).toBe(code))
  it('finds nothing for nonsense', () => expect(searchCountries('zzzz')).toEqual([]))
})

describe('demo and real never mix', () => {
  const accounts = [account('demo', true), account('real', false), account('other', false, 'JPY')]

  it('offers only accounts of the post’s kind, and posts that have one', () => {
    expect(accountsFor(post('p', true), accounts).map(({ id }) => id)).toEqual(['demo'])
    expect(accountsFor(post('p', false), accounts).map(({ id }) => id)).toEqual(['real', 'other'])
    expect(usablePosts([post('a', true), post('b', false)], [account('demo', true)]).map(({ targetId }) => targetId)).toEqual(['a'])
  })
  it('drops an account that no longer fits when the post changes', () => {
    const chosen = withPost(filled({ accountId: 'real' }), post('a', true), accounts)
    expect(chosen.accountId).toBe('demo')
    expect(withPost(chosen, post('b', false), accounts).accountId).toBeNull()
    expect(withPost(filled({ accountId: 'other' }), post('b', false), accounts).accountId).toBe('other')
  })
  it('says what is missing', () => {
    expect(blockerFor([], [])).toBe('no_account')
    expect(blockerFor([], accounts)).toBe('no_post')
    expect(blockerFor([post('b', false)], [account('demo', true)])).toBe('no_match')
    expect(blockerFor([post('b', false)], accounts)).toBeNull()
  })
})

describe('the form', () => {
  it('starts with tomorrow at nine for seven days and no guess about countries', () => {
    expect(newDraft(Date.now())).toMatchObject({ start: '2026-12-26T09:00', end: '2027-01-02T09:00', countries: [], budget: '' })
  })
  it('turns into exactly what the API takes', () => {
    expect(check(filled({ budget: '1,200.50' })).input).toEqual({
      adAccountId: 'real',
      targetId: 'p',
      name: 'Winter tune-up',
      dailyBudget: 120_050,
      startAt: at('2026-12-26T09:00'),
      endAt: at('2027-01-02T09:00'),
      audience: { countries: ['US'], ageMin: 18, ageMax: 65 },
    })
  })
  it('names every problem', () => {
    const { errors } = checkDraft(filled({ budget: '', start: '', end: '', countries: [], ageMin: 40, ageMax: 30 }), undefined, undefined, Date.now())
    expect(Object.keys(errors ?? {}).sort()).toEqual(['account', 'ages', 'budget', 'countries', 'end', 'post', 'start'])
    expect(check(filled({ start: '2026-12-24T09:00' })).errors?.start).toMatch(/has passed/)
    expect(check(withEnd(filled(), '2026-12-26T18:00')).errors?.end).toBe('An ad runs for at least a day. End it Sun 27 Dec at 9:00\u00a0am or later.')
  })
  it('keeps the length when the start moves, also while a year is half typed', () => {
    const longer = withEnd(filled(), '2027-01-05T09:00')
    expect(withStart(longer, '2027-01-01T10:00').end).toBe('2027-01-11T10:00')
    expect(withStart(longer, '0002-01-01T10:00').end).toBe(longer.end)
    expect(withStart(longer, '').end).toBe(longer.end)
  })
  it('does not add a day to the total when the clocks go back', () => {
    const autumn = withDays(withStart(filled(), '2027-11-05T09:00'), 7)
    const { input } = check(autumn)
    expect(autumn.end).toBe('2027-11-12T08:00')
    expect(input && adTotal(input)).toBe(8400)
  })
  it('fills in a failed ad again, moving only dates that have passed', () => {
    const old = ad({ status: 'failed', startAt: at('2026-12-20T08:00'), endAt: at('2026-12-23T08:00'), dailyBudget: 1250 })
    expect(draftFrom(old, Date.now())).toMatchObject({ targetId: 'p', accountId: 'real', budget: '12.50', start: '2026-12-26T09:00', end: '2026-12-29T09:00', ageMin: 25, ageMax: 60 })
    expect(draftFrom(ad({ startAt: at('2026-12-28T08:00'), endAt: at('2026-12-30T08:00') }), Date.now())).toMatchObject({ start: '2026-12-28T08:00', end: '2026-12-30T08:00' })
  })
  it('names the ad after the post, cut between words', () => {
    expect(adName(post('p', false, 'Short'))).toBe('Short')
    expect(adName(post('p', false, 'word '.repeat(40)))).toBe('word '.repeat(12).trim())
    expect(adName(post('p', false, ''))).toBe('Post without text from Mon 21 Dec')
  })
})
