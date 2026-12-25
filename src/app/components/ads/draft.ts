import { type Ad, type AdAccount, type BoostablePost, type CreateAdInput, createAdSchema } from '@shared/contract'
import { fromLocalInput, toLocalInput } from '@/lib/format'
import { amountText, parseAmount } from './money'
import { DAY_MS, dayAndTime, postLine } from './words'

/** The form as typed. Money and times stay text until they are checked. */
export interface AdDraft {
  targetId: string | null
  accountId: string | null
  budget: string
  start: string
  end: string
  /** From the last pair of dates that made sense. Moving the start keeps it. */
  length: number
  countries: string[]
  ageMin: number
  ageMax: number
}

export type DraftField = 'post' | 'account' | 'budget' | 'start' | 'end' | 'countries' | 'ages'
export type DraftErrors = Partial<Record<DraftField, string>>

export const MAX_COUNTRIES = 25

// A demo post goes with a demo ad account and a real one with a real one.
export const accountsFor = (post: BoostablePost, accounts: AdAccount[]) => accounts.filter((account) => account.isDemo === post.channel.isDemo)
/** Newest first. */
export const usablePosts = (posts: BoostablePost[], accounts: AdAccount[]) =>
  posts.filter((post) => accountsFor(post, accounts).length > 0).sort((a, b) => b.publishedAt - a.publishedAt)

/** Why no ad can be made right now, or null when one can. */
export type Blocker = 'no_account' | 'no_post' | 'no_match'
export function blockerFor(posts: BoostablePost[], accounts: AdAccount[]): Blocker | null {
  if (accounts.length === 0) return 'no_account'
  if (posts.length === 0) return 'no_post'
  return usablePosts(posts, accounts).length === 0 ? 'no_match' : null
}

/** Nine tomorrow morning, local time. */
function tomorrow(now: number): number {
  const day = new Date(now)
  day.setDate(day.getDate() + 1)
  return day.setHours(9, 0, 0, 0)
}

const dates = (startAt: number, length: number) => ({ start: toLocalInput(startAt), end: toLocalInput(startAt + length), length })

/**
 * Countries come from the last ad when there is one, and are otherwise left
 * for the person to pick: a guess here would send money to the wrong place.
 */
export function newDraft(now: number, lastAd?: Ad): AdDraft {
  return {
    targetId: null,
    accountId: null,
    budget: '',
    ...dates(tomorrow(now), 7 * DAY_MS),
    countries: lastAd?.audience.countries ?? [],
    ageMin: lastAd?.audience.ageMin ?? 18,
    ageMax: lastAd?.audience.ageMax ?? 65,
  }
}

/** The same settings again. A start that has passed moves to tomorrow and keeps its length. */
export function draftFrom(ad: Ad, now: number): AdDraft {
  return {
    targetId: ad.post.targetId,
    accountId: ad.account.id,
    budget: amountText(ad.dailyBudget, ad.account.currency),
    ...dates(ad.startAt > now ? ad.startAt : tomorrow(now), ad.endAt - ad.startAt),
    countries: ad.audience.countries,
    ageMin: ad.audience.ageMin,
    ageMax: ad.audience.ageMax,
  }
}

/** Picks the post, and the ad account too when only one can go with it. */
export function withPost(draft: AdDraft, post: BoostablePost, accounts: AdAccount[]): AdDraft {
  const fitting = accountsFor(post, accounts)
  const kept = fitting.find((account) => account.id === draft.accountId)
  const only = fitting.length === 1 ? fitting[0] : undefined
  return { ...draft, targetId: post.targetId, accountId: (kept ?? only)?.id ?? null }
}

/** Dates mid-typing pass through years like 0020, which are not meant yet. */
const readTime = (value: string) => {
  const at = fromLocalInput(value)
  return Number.isNaN(at) || at < Date.UTC(2000, 0) ? null : at
}

export function withStart(draft: AdDraft, start: string): AdDraft {
  const at = readTime(start)
  return at === null ? { ...draft, start } : { ...draft, start, end: toLocalInput(at + draft.length) }
}

export function withEnd(draft: AdDraft, end: string): AdDraft {
  const run = readRun({ start: draft.start, end })
  return { ...draft, end, length: run ? run.endAt - run.startAt : draft.length }
}

/** Whole days of 24 hours, so a clock change does not add a day to the total. */
export function withDays(draft: AdDraft, days: number): AdDraft {
  const next = { ...draft, length: days * DAY_MS }
  return withStart(next, draft.start)
}

/** Null while either end is missing or the ad would be shorter than a day. */
export function readRun(draft: Pick<AdDraft, 'start' | 'end'>): { startAt: number; endAt: number } | null {
  const startAt = readTime(draft.start)
  const endAt = readTime(draft.end)
  return startAt !== null && endAt !== null && endAt - startAt >= DAY_MS ? { startAt, endAt } : null
}

/** For Meta's Ads Manager, where this is what the ad is listed under. */
export function adName(post: BoostablePost): string {
  const line = postLine(post)
  if (line.length <= 60) return line
  const cut = line.slice(0, 60)
  return cut.slice(0, cut.lastIndexOf(' ') > 30 ? cut.lastIndexOf(' ') : 60).replace(/\p{Cs}$/u, '')
}

export type CheckedDraft = { input: CreateAdInput; errors?: undefined } | { input?: undefined; errors: DraftErrors }

export function checkDraft(draft: AdDraft, post: BoostablePost | undefined, account: AdAccount | undefined, now: number): CheckedDraft {
  const errors: DraftErrors = {}
  if (!post) errors.post = 'Pick the post to promote.'
  if (!account) errors.account = 'Choose the ad account that pays.'

  const budget = parseAmount(draft.budget, account?.currency ?? 'USD')
  if (budget.error) errors.budget = budget.error

  const startAt = readTime(draft.start)
  const endAt = readTime(draft.end)
  if (startAt === null) errors.start = 'Pick when it starts.'
  else if (startAt < now - 60_000) errors.start = 'This start has passed. Pick a later one.'
  if (endAt === null) errors.end = 'Pick when it ends.'
  else if (startAt !== null && endAt - startAt < DAY_MS) errors.end = `An ad runs for at least a day. End it ${dayAndTime(startAt + DAY_MS)} or later.`

  if (draft.countries.length === 0) errors.countries = 'Pick at least one country.'
  else if (draft.countries.length > MAX_COUNTRIES) errors.countries = `Pick at most ${MAX_COUNTRIES} countries.`
  if (draft.ageMin > draft.ageMax) errors.ages = 'The youngest age is above the oldest.'

  if (!post || !account || budget.minor === undefined || startAt === null || endAt === null || Object.keys(errors).length > 0) return { errors }
  return {
    input: createAdSchema.parse({
      adAccountId: account.id,
      targetId: post.targetId,
      name: adName(post),
      dailyBudget: budget.minor,
      startAt,
      endAt,
      audience: { countries: draft.countries, ageMin: draft.ageMin, ageMax: draft.ageMax },
    } satisfies CreateAdInput),
  }
}
