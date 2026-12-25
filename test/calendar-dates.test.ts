import { describe, expect, it } from 'vitest'
import { addDays, firstDayOfWeek, minutesOf, openingTime, placeSearch, rangeInWords, readPlace, shiftDate, stepTime, timeOn, visibleRange, whyRefused } from '@/components/calendar/dates'

// Clocks in New York go forward on 14 March 2027 at 2 am and back on 7 November 2027 at 2 am.
process.env.TZ = 'America/New_York'
it('runs in New York time', () => expect([0, 6].map((month) => new Date(2027, month, 1).getTimezoneOffset())).toEqual([300, 240]))

const HOUR = 3_600_000
const local = (...parts: [number, number, number, number?, number?]) => new Date(...(parts as [number, number, number])).getTime()
const clock = (at: number) => `${new Date(at).getHours()}:${String(new Date(at).getMinutes()).padStart(2, '0')}`

describe('visible range', () => {
  it('covers seven whole days even when one has 23 or 25 hours', () => {
    const spring = visibleRange('week', new Date(2027, 2, 16), 0)
    expect(spring.days[0]).toEqual(new Date(2027, 2, 14))
    expect(spring.to - spring.from).toBe(7 * 24 * HOUR - HOUR)
    const autumn = visibleRange('week', new Date(2027, 10, 7), 1)
    expect(autumn.to - autumn.from).toBe(7 * 24 * HOUR + HOUR)
    expect(autumn.days.every((day) => day.getHours() === 0)).toBe(true)
  })

  it('shows whole weeks around a month', () => {
    const { days } = visibleRange('month', new Date(2026, 11, 25), 1)
    expect(days[0]).toEqual(new Date(2026, 10, 30))
    expect(days.at(-1)).toEqual(new Date(2027, 0, 3))
    // February 2027 starts on a Monday and is exactly four weeks long.
    expect(visibleRange('month', new Date(2027, 1, 10), 1).days).toHaveLength(28)
  })

  it('says the range once, with only the parts that differ', () => {
    const words = (date: Date) => rangeInWords('week', date, visibleRange('week', date, 1))
    expect(words(new Date(2026, 11, 23))).toBe('21 to 27 December 2026')
    expect(words(new Date(2026, 11, 2))).toBe('30 November to 6 December 2026')
    expect(words(new Date(2026, 11, 30))).toBe('28 December 2026 to 3 January 2027')
    const newYear = new Date(2026, 11, 30)
    expect(rangeInWords('week', newYear, visibleRange('week', newYear, 1), true)).toBe('28 Dec to 3 Jan 2027')
  })

  it('moves by month without skipping a short one', () => {
    expect(shiftDate('month', new Date(2027, 0, 31), 1)).toEqual(new Date(2027, 1, 28))
    expect(shiftDate('month', new Date(2027, 2, 31), -1)).toEqual(new Date(2027, 1, 28))
  })

  it('knows where the week starts', () => {
    expect(firstDayOfWeek('en-US')).toBe(0)
    expect(firstDayOfWeek('en-GB')).toBe(1)
  })
})

describe('address', () => {
  const now = local(2026, 11, 25, 11)
  it('survives a round trip', () => {
    for (const place of [{ view: 'month' as const, date: new Date(2027, 1, 3) }, { view: 'week' as const, date: new Date(2026, 11, 25) }]) {
      expect(readPlace(new URLSearchParams(placeSearch(place, now)), now)).toEqual(place)
    }
    expect(placeSearch({ view: 'week', date: new Date(2026, 11, 25) }, now)).toBe('')
  })
  it('falls back to this week when the address makes no sense', () => {
    expect(readPlace(new URLSearchParams('view=year&date=2026-02-31'), now)).toEqual({ view: 'week', date: new Date(2026, 11, 25) })
  })
})

describe('times across a clock change', () => {
  const springDay = new Date(2027, 2, 14)
  const autumnDay = new Date(2027, 10, 7)

  it('keeps the time on the clock when a post changes day', () => {
    const before = local(2027, 2, 13, 9, 30)
    const after = timeOn(springDay, minutesOf(before))
    expect(clock(after)).toBe('9:30')
    expect(after - before).toBe(23 * HOUR)
    expect(clock(timeOn(autumnDay, 9 * 60))).toBe('9:00')
  })

  it('turns a skipped time into one that exists', () => {
    expect(clock(timeOn(springDay, 2 * 60 + 30))).toBe('3:30')
  })

  it('steps through the change by the quarter hour, both ways', () => {
    const range = visibleRange('week', springDay, 0)
    const quarterTo2 = local(2027, 2, 14, 1, 45)
    const three = stepTime('week', 'ArrowDown', quarterTo2, range)!
    expect(clock(three)).toBe('3:00')
    expect(stepTime('week', 'ArrowUp', three, range)).toBe(quarterTo2)
  })

  it('reaches both of the 1:30s when clocks go back', () => {
    const range = visibleRange('week', autumnDay, 0)
    const first = timeOn(autumnDay, 90)
    const second = stepTime('week', 'PageDown', first, range)!
    expect(second - first).toBe(HOUR)
    expect(clock(second)).toBe('1:30')
  })
})

describe('moving with the keyboard', () => {
  const day = new Date(2026, 11, 25)
  const range = visibleRange('week', day, 1)

  it('snaps an odd time to the quarter hour in the direction of the key', () => {
    const odd = timeOn(day, 9 * 60 + 7)
    expect(clock(stepTime('week', 'ArrowDown', odd, range)!)).toBe('9:15')
    expect(clock(stepTime('week', 'ArrowUp', odd, range)!)).toBe('9:00')
    expect(clock(stepTime('week', 'ArrowDown', timeOn(day, 540), range)!)).toBe('9:15')
    expect(clock(stepTime('week', 'ArrowUp', timeOn(day, 540), range)!)).toBe('8:45')
  })

  it('stops at the edges of the day and of the visible days', () => {
    const last = timeOn(day, 23 * 60 + 45)
    expect(stepTime('week', 'ArrowDown', last, range)).toBe(last)
    const monday = timeOn(range.days[0]!, 540)
    expect(stepTime('week', 'ArrowLeft', monday, range)).toBe(monday)
  })

  it('moves by day and by week in the month view, keeping the time', () => {
    const month = visibleRange('month', day, 1)
    expect(stepTime('month', 'ArrowDown', timeOn(day, 540), month)).toBe(timeOn(addDays(day, 7), 540))
    expect(stepTime('month', 'a', timeOn(day, 540), month)).toBeNull()
  })
})

describe('what can be scheduled', () => {
  const now = local(2026, 11, 25, 11, 10)
  it('refuses the past and says what has passed', () => {
    expect(whyRefused(now, now)).toBeNull()
    expect(whyRefused(local(2026, 11, 25, 11), now)).toBe('11:00 am has passed')
    expect(whyRefused(local(2026, 11, 22, 23), now)).toBe('Tue 22 Dec has passed')
  })
  it('opens a day at 9 am, or soon when that has gone', () => {
    expect(clock(openingTime(new Date(2026, 11, 26), now))).toBe('9:00')
    expect(clock(openingTime(new Date(2026, 11, 25), now))).toBe('12:00')
    expect(clock(openingTime(new Date(2026, 11, 25), local(2026, 11, 25, 23, 20)))).toBe('23:45')
  })
})
