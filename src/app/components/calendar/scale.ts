// The week view's time scale. Every visible day shares one scale, so a line
// across the week is one moment of the day. The scale is elastic: hours nobody
// uses are folded thin, and where posts are close together time is stretched
// until each has room. A slab therefore always starts at its true place.

export const STEP_MINUTES = 15
const STEPS_PER_HOUR = 60 / STEP_MINUTES
const STEPS_PER_DAY = 24 * STEPS_PER_HOUR

/** Shown in full even when empty: 8 am to 7 pm. */
export const WORKING_HOURS = { from: 8, to: 19 }
export const MIN_HOUR_HEIGHT = 44
export const MAX_HOUR_HEIGHT = 96
const FOLDED_HOUR_HEIGHT = 5
/** A fold has to fit its own label. */
const MIN_FOLD_HEIGHT = 20

/** The least a slab needs: a line for the time and one for the text. */
export const SLAB_HEIGHT = 40
/** From four posts in the same quarter of an hour, each gets a single line. */
export const ROW_HEIGHT = 22
const CROWD = 4
export const SLAB_GAP = 2

const slabHeight = (count: number) => (count >= CROWD ? ROW_HEIGHT : SLAB_HEIGHT)

/** Hours, `to` not included. */
export interface HourRange {
  from: number
  to: number
}

export interface Scale {
  /** Where each quarter of an hour starts, in pixels, and the end of the day last. */
  offsets: number[]
  folds: HourRange[]
  height: number
}

export interface ScaleInput {
  /** For each visible day, the minute of the day of every post. */
  days: number[][]
  /** Hours outside working hours that someone unfolded. */
  unfolded: ReadonlySet<number>
}

const stepOf = (minutes: number) => Math.min(STEPS_PER_DAY - 1, Math.max(0, Math.floor(minutes / STEP_MINUTES)))
const isWorking = (hour: number) => hour >= WORKING_HOURS.from && hour < WORKING_HOURS.to

/** Runs of consecutive hours for which `test` holds. */
export function hourRuns(test: (hour: number) => boolean): HourRange[] {
  const runs: HourRange[] = []
  for (let hour = 0; hour < 24; hour++) {
    if (!test(hour)) continue
    const last = runs.at(-1)
    if (last?.to === hour) last.to = hour + 1
    else runs.push({ from: hour, to: hour + 1 })
  }
  return runs
}

/** Hours that have to be folded out because a post is in them. */
export const busyHours = (days: number[][]) => new Set(days.flat().map((minutes) => Math.floor(minutes / 60)))

function findFolds({ days, unfolded }: ScaleInput): HourRange[] {
  const busy = busyHours(days)
  // Folding a single hour saves nothing and costs a break in the scale.
  return hourRuns((hour) => !isWorking(hour) && !busy.has(hour) && !unfolded.has(hour)).filter((run) => run.to - run.from > 1)
}

function countSteps(minutes: number[]): Map<number, number> {
  const counts = new Map<number, number>()
  for (const step of minutes.map(stepOf).sort((a, b) => a - b)) counts.set(step, (counts.get(step) ?? 0) + 1)
  return counts
}

/**
 * How many pixels the slabs of one day need, and between which steps. Every
 * slab has to start inside its own quarter hour, or it would sit beside a later
 * time than its own; all of them have to end before the next post.
 */
function neededRoom(minutes: number[]) {
  const steps = [...countSteps(minutes)]
  return steps.flatMap(([from, count], index) => {
    const each = slabHeight(count) + SLAB_GAP
    return [
      { from, to: from + 1, pixels: (count - 1) * each },
      { from, to: steps[index + 1]?.[0] ?? STEPS_PER_DAY, pixels: count * each },
    ]
  })
}

export function buildScale(input: ScaleInput, hourHeight: number): Scale {
  const folds = findFolds(input)
  const foldOf = (step: number) => folds.find((fold) => step >= fold.from * STEPS_PER_HOUR && step < fold.to * STEPS_PER_HOUR)
  const heights = Array.from({ length: STEPS_PER_DAY }, (_, step) => {
    const fold = foldOf(step)
    return (fold ? Math.max(FOLDED_HOUR_HEIGHT, MIN_FOLD_HEIGHT / (fold.to - fold.from)) : hourHeight) / STEPS_PER_HOUR
  })

  // Shortest stretches first: what they add often covers the longer ones around them.
  const needs = input.days.flatMap(neededRoom).sort((a, b) => a.to - a.from - (b.to - b.from))
  for (const { from, to, pixels } of needs) {
    const missing = pixels - heights.slice(from, to).reduce((sum, height) => sum + height, 0)
    if (missing <= 0) continue
    const open = Array.from({ length: to - from }, (_, index) => from + index).filter((step) => !foldOf(step))
    for (const step of open) heights[step]! += missing / open.length
  }

  const offsets = [0]
  for (const height of heights) offsets.push(offsets.at(-1)! + height)
  return { offsets, folds, height: offsets.at(-1)! }
}

/** The scale with the tallest hours that still fit in `available` pixels. */
export function fitScale(input: ScaleInput, available: number): Scale {
  let low = MIN_HOUR_HEIGHT
  let high = MAX_HOUR_HEIGHT
  while (high - low > 0.25) {
    const middle = (low + high) / 2
    if (buildScale(input, middle).height <= available) low = middle
    else high = middle
  }
  return buildScale(input, low)
}

export function yAt({ offsets }: Scale, minutes: number): number {
  const step = stepOf(minutes)
  const start = offsets[step]!
  return start + (offsets[step + 1]! - start) * Math.min(1, minutes / STEP_MINUTES - step)
}

export const foldAt = ({ folds }: Scale, minutes: number) => folds.find((fold) => minutes >= fold.from * 60 && minutes < fold.to * 60)

/** The nearest time something can be dropped at: quarter hours, or whole hours inside a fold. */
export function dropMinutes(scale: Scale, y: number): number {
  let best = 0
  for (let minutes = 0; minutes < 24 * 60; minutes += STEP_MINUTES) {
    if (minutes % 60 !== 0 && foldAt(scale, minutes)) continue
    if (Math.abs(yAt(scale, minutes) - y) < Math.abs(yAt(scale, best) - y)) best = minutes
  }
  return best
}

/** The start of the quarter hour under `y`. */
export function slotMinutes({ offsets }: Scale, y: number): number {
  const next = offsets.findIndex((offset) => offset > y)
  return (next === -1 ? STEPS_PER_DAY - 1 : Math.max(0, next - 1)) * STEP_MINUTES
}

export interface Placement {
  top: number
  height: number
}

/**
 * Where each slab of one day goes. `slabs` are in time order. A slab takes the
 * height it would like as far as the next one and its own quarter hour allow,
 * and never less than the scale has kept for it.
 */
export function placeSlabs(scale: Scale, slabs: { minutes: number; wanted: number }[]): Placement[] {
  const groups = [...Map.groupBy(slabs, (slab) => stepOf(slab.minutes))]
  return groups.flatMap(([step, group], index) => {
    const start = scale.offsets[step]!
    const end = scale.offsets[groups[index + 1]?.[0] ?? STEPS_PER_DAY]!
    const least = slabHeight(group.length)
    const evenly = (room: number, count: number) => (count === 0 ? Infinity : Math.floor(room / count) - SLAB_GAP)
    const quarter = scale.offsets[step + 1]! - start
    const most = Math.max(least, Math.min(evenly(end - start, group.length), evenly(quarter, group.length - 1)))
    let top = start
    return group.map(({ wanted }) => {
      const placement = { top, height: Math.min(most, Math.max(least, wanted)) }
      top += placement.height + SLAB_GAP
      return placement
    })
  })
}
