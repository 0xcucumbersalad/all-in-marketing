import { format, isValid, parse } from 'date-fns'
import { formatDayTime, formatTime } from '@/lib/format'
import { STEP_MINUTES } from './scale'

export type View = 'week' | 'month'

export interface VisibleRange {
  /** Local midnights, in order. */
  days: Date[]
  from: number
  /** Not included. */
  to: number
}

/** Midnight `amount` days later. Built from parts, because days are not always 24 hours long. */
export const addDays = (date: Date, amount: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + amount)
export const midnight = (at: Date | number) => addDays(new Date(at), 0)
export const sameDay = (a: Date | number, b: Date | number) => midnight(a).getTime() === midnight(b).getTime()

export const minutesOf = (at: number) => new Date(at).getHours() * 60 + new Date(at).getMinutes()
/** That time on that day by the clock on the wall. A time the clocks skip becomes the one an hour later. */
export const timeOn = (day: Date, minutes: number) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, minutes).getTime()

// ----------------------------------------------------------- what is visible

const weekStart = (date: Date, firstDay: number) => addDays(date, -((date.getDay() - firstDay + 7) % 7))

export function visibleRange(view: View, date: Date, firstDay: number): VisibleRange {
  const month = { first: new Date(date.getFullYear(), date.getMonth(), 1), next: new Date(date.getFullYear(), date.getMonth() + 1, 1) }
  const start = weekStart(view === 'week' ? date : month.first, firstDay)
  const days: Date[] = []
  while (view === 'week' ? days.length < 7 : days.length === 0 || days.length % 7 !== 0 || addDays(start, days.length) < month.next) {
    days.push(addDays(start, days.length))
  }
  return { days, from: start.getTime(), to: addDays(start, days.length).getTime() }
}

/** The same place one week or month on. The 31st goes to the last day of a shorter month. */
export function shiftDate(view: View, date: Date, by: 1 | -1): Date {
  if (view === 'week') return addDays(date, 7 * by)
  const lastDay = new Date(date.getFullYear(), date.getMonth() + by + 1, 0).getDate()
  return new Date(date.getFullYear(), date.getMonth() + by, Math.min(date.getDate(), lastDay))
}

/** 21 to 27 December 2026, or December 2026. `short` is for phones: 28 Dec to 3 Jan 2027. */
export function rangeInWords(view: View, date: Date, { days }: VisibleRange, short = false): string {
  if (view === 'month') return format(date, 'MMMM yyyy')
  const first = days[0]!
  const last = days.at(-1)!
  const month = short ? 'MMM' : 'MMMM'
  const start = first.getMonth() === last.getMonth() ? 'd' : short || first.getFullYear() === last.getFullYear() ? `d ${month}` : `d ${month} yyyy`
  return `${format(first, start)} to ${format(last, `d ${month} yyyy`)}`
}

/** Without a date in the address the calendar follows today, also past midnight. */
export function readPlace(params: URLSearchParams, now: number): { view: View; date: Date } {
  const date = parse(params.get('date') ?? '', 'yyyy-MM-dd', midnight(now))
  return { view: params.get('view') === 'month' ? 'month' : 'week', date: isValid(date) ? date : midnight(now) }
}

export function placeSearch({ view, date }: { view: View; date: Date }, now: number): string {
  const params = new URLSearchParams()
  if (view === 'month') params.set('view', view)
  if (!sameDay(date, now)) params.set('date', format(date, 'yyyy-MM-dd'))
  return params.size ? `?${params}` : ''
}

/** 0 is Sunday. Monday where the browser cannot say. */
export function firstDayOfWeek(language: string): number {
  const locale = new Intl.Locale(language) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } }
  return ((locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay ?? 1) % 7
}

/** Pacific Time, not Pacific Standard Time: the visible days may be on either side of a clock change. */
export const zoneName = () =>
  new Intl.DateTimeFormat('en', { timeZoneName: 'longGeneric' }).formatToParts().find((part) => part.type === 'timeZoneName')?.value ?? ''

// ------------------------------------------------------------ moving a post

/** Why nothing can be scheduled at `at`, or null when it can. */
export function whyRefused(at: number, now: number): string | null {
  if (at >= now) return null
  return `${sameDay(at, now) ? formatTime(at) : format(at, 'EEE d MMM')} has passed`
}

/** The time a post without one gets when only a day is chosen: 9 am, or soon if that has passed. */
export function openingTime(day: Date, now: number): number {
  const morning = timeOn(day, 9 * 60)
  if (morning >= now || !sameDay(day, now)) return morning
  const nextHour = timeOn(day, (new Date(now).getHours() + 1) * 60)
  return sameDay(nextHour, day) ? nextHour : timeOn(day, 24 * 60 - STEP_MINUTES)
}

const STEP_MS = STEP_MINUTES * 60_000

/**
 * Where an arrow key takes a post that is being moved, or null for other keys.
 * Up and down count real minutes, so they pass through a clock change; left and
 * right keep the time on the clock.
 */
export function stepTime(view: View, key: string, at: number, { days, from, to }: VisibleRange): number | null {
  const byDays = (amount: number) => timeOn(addDays(new Date(at), amount), minutesOf(at))
  const moves: Record<string, () => number> =
    view === 'month'
      ? { ArrowLeft: () => byDays(-1), ArrowRight: () => byDays(1), ArrowUp: () => byDays(-7), ArrowDown: () => byDays(7) }
      : {
          ArrowLeft: () => byDays(-1),
          ArrowRight: () => byDays(1),
          ArrowUp: () => Math.ceil(at / STEP_MS - 1) * STEP_MS,
          ArrowDown: () => Math.floor(at / STEP_MS + 1) * STEP_MS,
          PageUp: () => at - 3_600_000,
          PageDown: () => at + 3_600_000,
        }
  const next = moves[key]?.()
  if (next === undefined) return null
  const day = days.find((candidate) => sameDay(candidate, at))
  const leavesDay = view === 'week' && !key.includes('Left') && !key.includes('Right') && day && !sameDay(next, day)
  return next < from || next >= to || leavesDay ? at : next
}

/** For the middle of a sentence: "tomorrow at 9:00 am". */
export const dayTimeInSentence = (at: number) => formatDayTime(at).replace(/^(Today|Tomorrow|Yesterday)/, (word) => word.toLowerCase())
