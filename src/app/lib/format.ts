import { format, isSameYear, isToday, isTomorrow, isYesterday } from 'date-fns'

// Times are shown in the browser's own time zone everywhere.

export const timeZoneName = () =>
  new Intl.DateTimeFormat('en', { timeZoneName: 'long' }).formatToParts().find((part) => part.type === 'timeZoneName')?.value ?? ''

/** 9:30 am */
export const formatTime = (at: number | Date) => format(at, 'h:mm aaa')

/** Today, Tomorrow, or Tue 29 Dec */
export function formatDay(at: number | Date): string {
  if (isToday(at)) return 'Today'
  if (isTomorrow(at)) return 'Tomorrow'
  if (isYesterday(at)) return 'Yesterday'
  return format(at, isSameYear(at, new Date()) ? 'EEE d MMM' : 'EEE d MMM yyyy')
}

export const formatDayTime = (at: number | Date) => `${formatDay(at)} at ${formatTime(at)}`

/** Value for <input type="datetime-local">, in local time. */
export const toLocalInput = (at: number | Date) => format(at, "yyyy-MM-dd'T'HH:mm")
export const fromLocalInput = (value: string) => new Date(value).getTime()

export function formatBytes(bytes: number): string {
  if (bytes < 1_000_000) return `${Math.max(1, Math.round(bytes / 1_000))} KB`
  return `${(bytes / 1_000_000).toFixed(bytes < 10_000_000 ? 1 : 0)} MB`
}

/** `minor` is in the currency's smallest unit, as Meta stores money. */
export function formatMoney(minor: number, currency: string): string {
  const formatter = new Intl.NumberFormat('en', { style: 'currency', currency })
  const digits = formatter.resolvedOptions().maximumFractionDigits ?? 2
  return formatter.format(minor / 10 ** digits)
}
