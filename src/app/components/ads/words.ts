import { differenceInCalendarDays } from 'date-fns'
import { type Ad, type AdAudience, type AdStatus, adTotal, type BoostablePost } from '@shared/contract'
import { formatDay, formatTime } from '@/lib/format'
import { formatMoney } from '@shared/money'
import { countryName } from './countries'

export const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000

type Run = Pick<Ad, 'startAt' | 'endAt'>

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`

/** Counted by adTotal itself, so the explanation always matches the total. */
export const billedDays = (run: Run) => adTotal({ ...run, dailyBudget: 1 })

/** 7 days at $12.00 */
export const daysAtBudget = (ad: Run & Pick<Ad, 'dailyBudget'>, currency: string) => `${count(billedDays(ad), 'day')} at ${formatMoney(ad.dailyBudget, currency)}`

/** The same, and why the count is one more than the dates suggest. */
export function explainTotal(ad: Run & Pick<Ad, 'dailyBudget'>, currency: string): string {
  const partial = (ad.endAt - ad.startAt) % DAY_MS !== 0
  return `${daysAtBudget(ad, currency)}${partial ? ', counting the last part of a day as a whole one' : ''}`
}

export function ageWords({ ageMin, ageMax }: Pick<AdAudience, 'ageMin' | 'ageMax'>): string {
  if (ageMax === 65) return `${ageMin} and older`
  return ageMin === ageMax ? `aged ${ageMin}` : `${ageMin} to ${ageMax}`
}

/** United States, 25 to 60. Lists are cut after two names unless `all` is set. */
export function audienceWords(audience: AdAudience, options: { all?: boolean } = {}): string {
  const names = audience.countries.map(countryName)
  const listed = options.all || names.length <= 3 ? names : [...names.slice(0, 2), `${names.length - 2} more`]
  const last = listed.at(-1) ?? ''
  const countries = listed.length > 1 ? `${listed.slice(0, -1).join(', ')} and ${last}` : last
  return `${countries}, ${ageWords(audience)}`
}

/** "Today" and its siblings lose their capital in the middle of a sentence. */
export const midSentence = (day: string) => day.replace(/^(Today|Tomorrow|Yesterday)/, (word) => word.toLowerCase())

export const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** The year only helps when the date is far off. */
const shortDay = (at: number) => (Math.abs(at - Date.now()) < 180 * DAY_MS ? formatDay(at).replace(/ \d{4}$/, '') : formatDay(at))

export const runDates = ({ startAt, endAt }: Run) => `${shortDay(startAt)} to ${midSentence(shortDay(endAt))}`

/** tomorrow at 9:00 am, with the am kept on the line of its time. */
export const dayAndTime = (at: number) => midSentence(`${formatDay(at)} at ${formatTime(at).replace(' ', '\u00a0')}`)

function distance(from: number, to: number): string {
  if (to - from < HOUR_MS) return 'less than an hour'
  if (to - from < DAY_MS) return count(Math.floor((to - from) / HOUR_MS), 'hour')
  return count(differenceInCalendarDays(to, from), 'day')
}

/** Nothing for an ad that never ran or is over. */
export function timeLeft(ad: Run & Pick<Ad, 'status'>, now: number): string | null {
  const state = currentStatus(ad, now)
  if (state !== 'active' && state !== 'paused') return null
  if (ad.startAt > now) return state === 'active' ? `Starts in ${distance(now, ad.startAt)}` : `Runs ${count(billedDays(ad), 'day')}`
  return sentence(`${distance(now, ad.endAt)} left`)
}

/** An ad past its end is over, whether or not the server has noticed yet. */
export const currentStatus = (ad: Pick<Ad, 'status' | 'endAt'>, now: number): AdStatus =>
  (ad.status === 'active' || ad.status === 'paused') && ad.endAt <= now ? 'ended' : ad.status

const order: Record<AdStatus, number> = { active: 0, failed: 1, creating: 1, paused: 1, ended: 2 }

/** What is spending first, what is over last, newest first in between. */
export const sortAds = (ads: Ad[], now: number) =>
  [...ads].sort((a, b) => order[currentStatus(a, now)] - order[currentStatus(b, now)] || b.createdAt - a.createdAt)

/** The post in one line. Posts can be a picture with no text. */
export const postLine = (post: Pick<BoostablePost, 'text' | 'publishedAt'>) =>
  post.text.replace(/\s+/g, ' ').trim() || `Post without text from ${midSentence(formatDay(post.publishedAt))}`
