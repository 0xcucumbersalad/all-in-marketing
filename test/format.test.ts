import { afterEach, beforeEach, expect, it } from 'vitest'
import { fromLocalInput, toLocalInput } from '@/lib/format'

const zone = process.env.TZ
beforeEach(() => {
  process.env.TZ = 'America/New_York'
})
afterEach(() => {
  if (zone === undefined) delete process.env.TZ
  else process.env.TZ = zone
})

it('keeps a time in the hour that happens twice when nobody changed it', () => {
  // 1:30 am on 7 November 2027 in New York, before and after the clocks go back.
  const [first, second] = [Date.UTC(2027, 10, 7, 5, 30), Date.UTC(2027, 10, 7, 6, 30)]
  expect(toLocalInput(first)).toBe(toLocalInput(second))
  expect([fromLocalInput(toLocalInput(first), first), fromLocalInput(toLocalInput(second), second)]).toEqual([first, second])
})

it('reads a changed time as local time', () => {
  expect(fromLocalInput('2027-06-01T09:00', Date.UTC(2027, 10, 7, 6, 30))).toBe(Date.UTC(2027, 5, 1, 13))
})
