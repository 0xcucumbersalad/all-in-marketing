import { addDays, isMonday, isSameDay, nextMonday, set } from 'date-fns'
import { formatDayTime, formatTime } from '@/lib/format'

export interface QuickPick {
  label: string
  at: number
}

const HOUR = 3_600_000
/** Lunch, after work, evening: when a post later today is likely to be seen. */
const LATER_TODAY = [12, 15, 18, 20]

const atHour = (day: Date, hours: number) => set(day, { hours, minutes: 0, seconds: 0, milliseconds: 0 })

/** Times worth offering at `now`. Only future ones, and never the same one twice. */
export function quickPicks(now: Date): QuickPick[] {
  const later = LATER_TODAY.map((hour) => atHour(now, hour)).find((time) => time.getTime() - now.getTime() >= HOUR)
  const tomorrow = atHour(addDays(now, 1), 9)
  const monday = atHour(nextMonday(now), 9)

  const picks: QuickPick[] = []
  if (later) picks.push({ label: `Later today at ${formatTime(later)}`, at: later.getTime() })
  picks.push({ label: `Tomorrow at ${formatTime(tomorrow)}`, at: tomorrow.getTime() })
  if (!isSameDay(monday, tomorrow)) picks.push({ label: `${isMonday(now) ? 'Next Monday' : 'Monday'} at ${formatTime(monday)}`, at: monday.getTime() })
  return picks
}

/** The first of these that is still ahead, else tomorrow at 9. */
export function startingTime(now: Date, ...wanted: (number | null | undefined)[]): number {
  return wanted.find((at) => at && at > now.getTime()) || atHour(addDays(now, 1), 9).getTime()
}

/** Reads `?at=`. Anything that is not a time in the future is ignored. */
export function readSuggestedTime(value: string | null, now: number): number | null {
  const at = Number(value)
  return Number.isSafeInteger(at) && at > now && at < 8.64e15 ? at : null
}

/** `formatDayTime` for the middle of a sentence: "tomorrow at 9:00 am". */
export const whenInSentence = (at: number) => formatDayTime(at).replace(/^(Today|Tomorrow|Yesterday)/, (word) => word.toLowerCase())
