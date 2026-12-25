import { format, isSameYear, isToday, isTomorrow, isYesterday } from 'date-fns'

// Times are shown in the browser's own time zone everywhere.

/** Without standard or daylight, because the dates it stands next to can fall in either. */
export const timeZoneName = () =>
  new Intl.DateTimeFormat('en', { timeZoneName: 'longGeneric' }).formatToParts().find((part) => part.type === 'timeZoneName')?.value ?? ''

/** 9:30 am */
export const formatTime = (at: number | Date) => format(at, 'h:mm aaa')

/** Today, Tomorrow, or Tue 29 Dec */
export function formatDay(at: number | Date): string {
  if (isToday(at)) return 'Today'
  if (isTomorrow(at)) return 'Tomorrow'
  if (isYesterday(at)) return 'Yesterday'
  return format(at, isSameYear(at, new Date()) ? 'EEE d MMM' : 'EEE d MMM yyyy')
}

/** 29 Dec 2026, for the middle of a sentence. */
export const formatDate = (at: number | Date) => format(at, 'd MMM yyyy')

export const formatDayTime = (at: number | Date) => `${formatDay(at)} at ${formatTime(at)}`

/** Value for <input type="datetime-local">, in local time. */
export const toLocalInput = (at: number | Date) => format(at, "yyyy-MM-dd'T'HH:mm")
/**
 * `before` is the time the field started from, given back when nobody changed
 * it: in the hour that repeats when clocks go back, the text alone fits two.
 */
export const fromLocalInput = (value: string, before?: number | null) =>
  before != null && toLocalInput(before) === value ? before : new Date(value).getTime()

export function formatBytes(bytes: number): string {
  if (bytes < 1_000_000) return `${Math.max(1, Math.round(bytes / 1_000))} KB`
  return `${(bytes / 1_000_000).toFixed(bytes < 10_000_000 ? 1 : 0)} MB`
}
