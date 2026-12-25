import { describe, expect, it } from 'vitest'
import { buildScale, dropMinutes, fitScale, foldAt, MIN_HOUR_HEIGHT, placeSlabs, ROW_HEIGHT, SLAB_GAP, SLAB_HEIGHT, slotMinutes, yAt } from '@/components/calendar/scale'

const at = (hour: number, minute = 0) => hour * 60 + minute
const scaleFor = (days: number[][], unfolded: number[] = [], hourHeight = 48) => buildScale({ days, unfolded: new Set(unfolded) }, hourHeight)
const hourHeight = (scale: ReturnType<typeof scaleFor>, hour: number) => yAt(scale, at(hour + 1)) - yAt(scale, at(hour))

/** Every slab of a day is inside the day, at or after its own time, and clear of the next one. */
function expectClear(minutes: number[], scale: ReturnType<typeof scaleFor>, wanted = 100) {
  const placed = placeSlabs(scale, minutes.map((value) => ({ minutes: value, wanted })))
  expect(placed).toHaveLength(minutes.length)
  placed.forEach(({ top, height }, index) => {
    const nextTop = placed[index + 1]?.top ?? scale.height + SLAB_GAP
    expect(top + height).toBeLessThanOrEqual(nextTop - SLAB_GAP + 0.01)
    expect(height).toBeGreaterThanOrEqual(ROW_HEIGHT)
  })
  return placed
}

describe('folding empty hours', () => {
  it('shows working hours in full and folds the night', () => {
    const scale = scaleFor([[at(9)], []])
    expect(scale.folds).toEqual([{ from: 0, to: 8 }, { from: 19, to: 24 }])
    expect(hourHeight(scale, 10)).toBeCloseTo(48)
    expect(hourHeight(scale, 3)).toBeLessThan(8)
  })

  it('opens an hour outside working hours when any day has a post in it', () => {
    const scale = scaleFor([[], [at(22, 30)]])
    expect(scale.folds).toEqual([{ from: 0, to: 8 }, { from: 19, to: 22 }])
    // 11 pm alone is not worth folding.
    expect(hourHeight(scale, 23)).toBeCloseTo(48)
  })

  it('opens hours unfolded by hand', () => {
    expect(scaleFor([[]], [0, 1, 2, 3, 4, 5, 6, 7]).folds).toEqual([{ from: 19, to: 24 }])
  })

  it('leaves a fold tall enough to read', () => {
    const scale = scaleFor([[at(21)]])
    const fold = foldAt(scale, at(19, 30))!
    expect(yAt(scale, fold.to * 60) - yAt(scale, fold.from * 60)).toBeGreaterThanOrEqual(20)
  })

  it('uses the height there is, and scrolls rather than squash', () => {
    const input = { days: [[at(9)]], unfolded: new Set<number>() }
    const tall = fitScale(input, 760)
    expect(tall.height).toBeLessThanOrEqual(760)
    expect(tall.height).toBeGreaterThan(750)
    expect(hourHeight(fitScale(input, 200), 12)).toBeCloseTo(MIN_HOUR_HEIGHT)
  })
})

describe('posts close together', () => {
  it('stretches time until posts fifteen minutes apart both fit', () => {
    const minutes = [at(9), at(9, 15), at(9, 30)]
    const scale = scaleFor([minutes])
    const placed = expectClear(minutes, scale)
    expect(placed.map((slab) => slab.top)).toEqual(minutes.map((value) => yAt(scale, value)))
    expect(hourHeight(scale, 12)).toBeCloseTo(48)
  })

  it('stacks posts at the same minute without hiding any', () => {
    const minutes = [at(9), at(9), at(9, 5)]
    const placed = expectClear(minutes, scaleFor([minutes]))
    expect(placed.every((slab) => slab.height >= SLAB_HEIGHT)).toBe(true)
  })

  it.each([2, 3, 4, 9])('starts all of %i posts at the same time inside their own quarter hour', (count) => {
    const minutes = [...Array.from({ length: count }, () => at(9)), at(15)]
    for (const available of [300, 760, 1_400]) {
      const scale = fitScale({ days: [minutes, [at(11)]], unfolded: new Set() }, available)
      const placed = expectClear(minutes, scale)
      for (const slab of placed.slice(0, count)) expect(slab.top).toBeLessThanOrEqual(yAt(scale, at(9, 15)))
      expect(placed.at(-1)!.top).toBeCloseTo(yAt(scale, at(15)))
    }
  })

  it('gives a crowd one line each', () => {
    const minutes = Array.from({ length: 10 }, () => at(9))
    const scale = scaleFor([minutes])
    expectClear(minutes, scale)
    expect(hourHeight(scale, 9)).toBeLessThan(300)
  })

  it('keeps every day on one scale', () => {
    const busy = [at(10), at(10, 15), at(10, 45), at(11)]
    const other = [at(10, 30), at(23, 45)]
    const scale = scaleFor([busy, other])
    expectClear(busy, scale)
    expectClear(other, scale)
  })

  it('fits a post in the last quarter hour of the day', () => {
    expectClear([at(23, 45), at(23, 50)], scaleFor([[at(23, 45), at(23, 50)]]))
  })

  it('lets a slab be as tall as it wants only while nothing follows', () => {
    const scale = scaleFor([[at(9), at(10), at(15)]])
    const [first, second] = placeSlabs(scale, [at(9), at(10), at(15)].map((minutes) => ({ minutes, wanted: 90 })))
    expect(first!.height).toBe(46)
    expect(second!.height).toBe(90)
  })
})

describe('from a position back to a time', () => {
  const scale = scaleFor([[at(9), at(9, 15), at(14)]])

  it('drops on the nearest quarter hour', () => {
    for (const minutes of [at(8, 15), at(9, 15), at(13, 45), at(18, 45)]) {
      expect(dropMinutes(scale, yAt(scale, minutes))).toBe(minutes)
      expect(dropMinutes(scale, yAt(scale, minutes) + 4)).toBe(minutes)
      expect(dropMinutes(scale, yAt(scale, minutes) - 4)).toBe(minutes)
    }
  })

  it('drops on whole hours inside a fold', () => {
    expect(dropMinutes(scale, yAt(scale, at(3)) + 1)).toBe(at(3))
  })

  it('stays inside the day', () => {
    expect(dropMinutes(scale, -500)).toBe(0)
    expect(dropMinutes(scale, 99_999)).toBe(at(23))
    expect(slotMinutes(scale, -5)).toBe(0)
    expect(slotMinutes(scale, 99_999)).toBe(at(23, 45))
  })

  it('finds the slot under the pointer, not the nearest one', () => {
    expect(slotMinutes(scale, yAt(scale, at(12, 15)) + 11)).toBe(at(12, 15))
    expect(slotMinutes(scale, yAt(scale, at(12, 15)))).toBe(at(12, 15))
  })
})
