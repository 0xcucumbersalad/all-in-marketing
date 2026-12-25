import { useDroppable } from '@dnd-kit/core'
import clsx from 'clsx'
import { format } from 'date-fns'
import { ChevronsDownUp, ChevronsUpDown, Plus } from 'lucide-react'
import { type MouseEvent, type ReactNode, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import type { Post } from '@shared/contract'
import { formatTime } from '@/lib/format'
import { minutesOf, openingTime, sameDay, timeOn, type VisibleRange, whyRefused } from './dates'
import { useInnerSize } from './hooks'
import type { ChannelMap } from './posts'
import { busyHours, dropMinutes, fitScale, foldAt, hourRuns, placeSlabs, SLAB_HEIGHT, slotMinutes, type HourRange, type Scale, yAt } from './scale'
import { Slab, SlabFace, wantedHeight } from './Slab'
import type { Drag, Surface } from './useCalendarDrag'

const AXIS = 60
const HEAD = 44
/** Space around the slabs in a column. */
const GUTTER = 3

const hours = Array.from({ length: 24 }, (_, hour) => hour)
const hourName = (hour: number) => `${hour % 12 || 12} ${hour % 24 < 12 ? 'am' : 'pm'}`
const foldName = ({ from, to }: HourRange) => `${hourName(from)} to ${hourName(to)}`

export interface ViewProps {
  range: VisibleRange
  /** In time order. */
  posts: Post[]
  channels: ChannelMap
  now: number
  drag: Drag | null
  surface: RefObject<Surface | null>
  openId: string | null
  onOpen: (post: Post) => void
  /** Starts a post at that time. */
  onWrite: (at: number) => void
}

interface WeekProps extends ViewProps {
  /** The posts have arrived, so the scale is final. */
  loaded: boolean
  onScaleChange: () => void
}

export function WeekView({ range, posts, channels, now, drag, surface, openId, onOpen, onWrite, loaded, onScaleChange }: WeekProps) {
  const scroller = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const { width, height } = useInnerSize(scroller)
  const [unfolded, setUnfolded] = useState<ReadonlySet<number>>(new Set())
  /** Unfolded only while a post is held over them. */
  const [peeked, setPeeked] = useState<ReadonlySet<number>>(new Set())
  const { setNodeRef } = useDroppable({ id: 'week' })

  const todayIndex = range.days.findIndex((day) => sameDay(day, now))
  const byDay = range.days.map((day) => posts.filter((post) => sameDay(post.scheduledAt!, day)))
  const minutes = byDay.map((list) => list.map((post) => minutesOf(post.scheduledAt!)))
  const minutesKey = JSON.stringify(minutes)
  const scale = useMemo(() => fitScale({ days: JSON.parse(minutesKey) as number[][], unfolded: new Set([...unfolded, ...peeked]) }, height - HEAD - 1), [minutesKey, unfolded, peeked, height])
  const columnWidth = Math.max(0, (width - AXIS) / 7)

  useLayoutEffect(() => {
    surface.current = {
      slabWidth: columnWidth - GUTTER * 2,
      timeAt: ({ pointer, middle, top }, post) => {
        const frame = scroller.current?.getBoundingClientRect()
        const area = body.current?.getBoundingClientRect()
        if (!frame || !area || pointer.x < area.left || pointer.x >= area.right || pointer.y < frame.top || pointer.y > frame.bottom) return null
        const day = range.days[Math.min(6, Math.max(0, Math.floor((middle - area.left - AXIS) / columnWidth)))]!
        const y = top - area.top
        // Put back where it was: keep a time that is not on the quarter hour.
        if (post.scheduledAt !== null && sameDay(post.scheduledAt, day) && Math.abs(yAt(scale, minutesOf(post.scheduledAt)) - y) < 4) return post.scheduledAt
        return timeOn(day, dropMinutes(scale, y))
      },
    }
    onScaleChange()
    return () => {
      surface.current = null
    }
  }, [scale, columnWidth, range, surface])

  // A post held over a fold for a moment opens it; the keyboard does so at once.
  const target = drag?.target ?? null
  const hoveredFold = target ? foldAt(scale, minutesOf(target.at)) : undefined
  const unfold = (fold: HourRange, setHours = setUnfolded) => setHours((last) => new Set([...last, ...hours.slice(fold.from, fold.to)]))
  useEffect(() => {
    if (!hoveredFold) return
    const timer = setTimeout(() => unfold(hoveredFold, setPeeked), drag?.by === 'keyboard' ? 0 : 600)
    return () => clearTimeout(timer)
  }, [hoveredFold?.from, hoveredFold?.to, drag?.by])

  const idle = drag === null
  useEffect(() => {
    if (idle) setPeeked((last) => (last.size ? new Set() : last))
  }, [idle])

  const landing = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (drag?.by === 'keyboard') landing.current?.scrollIntoView({ block: 'nearest' })
  }, [drag?.by, target?.at, scale])

  // When the day does not fit, open at now instead of at midnight.
  const opened = useRef(false)
  useLayoutEffect(() => {
    if (opened.current || !loaded || height === 0 || !scroller.current) return
    opened.current = true
    if (todayIndex >= 0) scroller.current.scrollTop = yAt(scale, minutesOf(now)) - height / 2
  }, [loaded, height, scale])

  const busy = busyHours(minutes)
  const foldable = hourRuns((hour) => unfolded.has(hour) && !busy.has(hour))
  const refold = (run: HourRange) => setUnfolded((last) => new Set([...last].filter((hour) => hour < run.from || hour >= run.to)))
  const nowY = yAt(scale, minutesOf(now))
  const columns = { gridTemplateColumns: `${AXIS}px repeat(7, minmax(0, 1fr))` }

  return (
    <div ref={scroller} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain bg-surface">
      <div className="sticky top-0 z-25 grid border-b border-line-strong bg-surface" style={{ ...columns, height: HEAD }}>
        <span />
        {range.days.map((day, index) => (
          <DayHead key={day.getTime()} day={day} now={now} today={index === todayIndex} roomy={columnWidth >= 124} />
        ))}
      </div>

      <div ref={setNodeRef}>
        <div ref={body} className="relative grid" style={{ ...columns, height: scale.height }}>
          <HourLines scale={scale} />
          <Axis scale={scale} hide={[todayIndex >= 0 ? nowY : null, target ? yAt(scale, minutesOf(target.at)) : null]} foldable={foldable} onUnfold={(fold) => unfold(fold)} onRefold={refold} />
          {range.days.map((day, index) => {
            const placed = placeSlabs(scale, byDay[index]!.map((post) => ({ minutes: minutesOf(post.scheduledAt!), wanted: wantedHeight(post, channels, columnWidth - GUTTER * 2) })))
            const isPast = todayIndex >= 0 ? index < todayIndex : day.getTime() < now
            return (
              <DayColumn key={day.getTime()} day={day} scale={scale} now={now} pastUntil={isPast ? scale.height : index === todayIndex ? nowY : 0} dragging={drag !== null} onUnfold={(fold) => unfold(fold)} onWrite={onWrite}>
                {byDay[index]!.map((post, order) => {
                  const { top, height: slabHeight } = placed[order]!
                  return (
                    <li key={post.id}>
                      <Slab post={post} channels={channels} open={openId === post.id} onOpen={onOpen} className="absolute" style={{ top, height: slabHeight, left: GUTTER, right: GUTTER }}>
                        <SlabFace post={post} channels={channels} width={columnWidth - GUTTER * 2} height={slabHeight} />
                      </Slab>
                    </li>
                  )
                })}
              </DayColumn>
            )
          })}

          {todayIndex >= 0 ? <NowLine y={nowY} now={now} column={todayIndex} columnWidth={columnWidth} /> : null}
          {drag && target ? (
            <Landing ref={landing} drag={drag} at={target.at} refused={target.refused} scale={scale} column={range.days.findIndex((day) => sameDay(day, target.at))} columnWidth={columnWidth} channels={channels} />
          ) : null}
        </div>
      </div>
    </div>
  )
}

/** One line an hour across all days. Inside a fold they bunch up, so it still reads as hours. */
const HourLines = ({ scale }: { scale: Scale }) =>
  hours.map((hour) => {
    const folded = foldAt(scale, hour * 60) !== undefined
    return <span key={hour} aria-hidden className={clsx('pointer-events-none absolute right-0 z-1 h-px', folded ? 'bg-line/60' : 'bg-line')} style={{ top: yAt(scale, hour * 60), left: folded ? AXIS : AXIS - 6 }} />
  })

function DayHead({ day, now, today, roomy }: { day: Date; now: number; today: boolean; roomy: boolean }) {
  const past = !today && day.getTime() < now
  const at = openingTime(day, now)
  return (
    <div className={clsx('group relative flex items-baseline gap-1.5 border-l border-line px-2 pt-2.5', today ? 'bg-marigold' : past && 'bg-sunken text-muted')} aria-current={today ? 'date' : undefined}>
      <span className="type-title text-xl">{format(day, 'd')}</span>
      <span className="type-narrow truncate font-semibold">{today ? (roomy ? `Today, ${format(day, 'EEE')}` : 'Today') : format(day, 'EEE')}</span>
      {whyRefused(at, now) === null ? (
        <Link
          to={`/compose?at=${at}`}
          aria-label={`Write a post for ${format(day, 'EEEE d MMMM')}`}
          title="Write a post for this day"
          className="absolute top-2 right-1.5 flex size-7 items-center justify-center rounded-control opacity-0 group-hover:opacity-100 hover:bg-ink/10 focus-visible:opacity-100"
        >
          <Plus size={16} aria-hidden />
        </Link>
      ) : null}
    </div>
  )
}

function Axis({ scale, hide, foldable, onUnfold, onRefold }: { scale: Scale; hide: (number | null)[]; foldable: HourRange[]; onUnfold: (fold: HourRange) => void; onRefold: (run: HourRange) => void }) {
  const covered = (y: number) => hide.some((other) => other !== null && Math.abs(other - y - 9) < 17)
  return (
    <div className="relative">
      {hours
        .filter((hour) => !foldAt(scale, hour * 60) && !covered(yAt(scale, hour * 60)))
        .map((hour) => (
          <span key={hour} className="type-narrow absolute right-2.5 text-xs text-muted" style={{ top: yAt(scale, hour * 60) + 1 }}>
            {hourName(hour)}
          </span>
        ))}
      {scale.folds.map((fold) => {
        const top = yAt(scale, fold.from * 60)
        return (
          <button
            key={fold.from}
            type="button"
            aria-label={`Show ${foldName(fold)}`}
            title={`Show ${foldName(fold)}`}
            onClick={() => onUnfold(fold)}
            className="type-narrow absolute inset-x-0 z-2 flex items-start justify-end gap-0.5 pt-0.5 pr-2.5 text-xs text-muted hover:bg-sunken hover:text-ink focus-visible:-outline-offset-2"
            style={{ top, height: yAt(scale, fold.to * 60 - 0.01) - top }}
          >
            <ChevronsUpDown size={12} aria-hidden className="mt-0.5" />
            {hourName(fold.from)}
          </button>
        )
      })}
      {foldable.map((run) => (
        <button
          key={run.from}
          type="button"
          aria-label={`Fold ${foldName(run)}`}
          title={`Fold ${foldName(run)}`}
          onClick={() => onRefold(run)}
          className="absolute z-2 flex size-6 items-center justify-center rounded-control text-muted hover:bg-sunken hover:text-ink"
          style={{ top: yAt(scale, run.from * 60) + 18, left: AXIS - 34 }}
        >
          <ChevronsDownUp size={13} aria-hidden />
        </button>
      ))}
    </div>
  )
}

function DayColumn({
  day,
  scale,
  now,
  pastUntil,
  dragging,
  onUnfold,
  onWrite,
  children,
}: {
  day: Date
  scale: Scale
  now: number
  pastUntil: number
  dragging: boolean
  onUnfold: (fold: HourRange) => void
  onWrite: (at: number) => void
  children: ReactNode
}) {
  const [slot, setSlot] = useState<number | null>(null)
  const minutesUnder = (event: MouseEvent<HTMLElement>) => slotMinutes(scale, event.clientY - event.currentTarget.getBoundingClientRect().top)
  const overSlab = (event: MouseEvent) => (event.target as Element).closest('[data-post]') !== null

  const onMove = (event: MouseEvent<HTMLElement>) => {
    const minutes = minutesUnder(event)
    const free = !overSlab(event) && !foldAt(scale, minutes) && whyRefused(timeOn(day, minutes), now) === null
    setSlot(free ? minutes : null)
  }
  const onClick = (event: MouseEvent<HTMLElement>) => {
    if (overSlab(event)) return
    const minutes = minutesUnder(event)
    const fold = foldAt(scale, minutes)
    if (fold) onUnfold(fold)
    else if (whyRefused(timeOn(day, minutes), now) === null) onWrite(timeOn(day, minutes))
  }

  return (
    <section aria-label={format(day, 'EEEE d MMMM')} className="relative min-w-0 border-l border-line" onMouseMove={onMove} onMouseLeave={() => setSlot(null)} onClick={onClick}>
      <span aria-hidden className={clsx('absolute inset-x-0 top-0', dragging ? 'bg-line/45' : 'bg-sunken')} style={{ height: pastUntil }} />
      {slot !== null && !dragging ? (
        <span aria-hidden className="type-narrow pointer-events-none absolute inset-x-0.75 z-2 flex cursor-pointer items-start gap-1 rounded-slab border border-dashed border-line-strong bg-surface px-1.5 pt-0.5 text-sm font-semibold text-muted" style={{ top: yAt(scale, slot), height: 22 }}>
          <Plus size={13} className="mt-0.5" />
          {formatTime(timeOn(day, slot))}
        </span>
      ) : null}
      <ol className="contents">{children}</ol>
    </section>
  )
}

/** Thin across the week and thick on today, behind the slabs so that no text is struck through, with the time on the scale. */
function NowLine({ y, now, column, columnWidth }: { y: number; now: number; column: number; columnWidth: number }) {
  return (
    <>
      <span aria-hidden className="pointer-events-none absolute right-0 z-2 h-px bg-marigold" style={{ top: y, left: AXIS }} />
      <span aria-hidden className="pointer-events-none absolute z-3 h-0.75 -translate-y-1/2 bg-marigold" style={{ top: y, left: AXIS + column * columnWidth, width: columnWidth }} />
      <AxisPlate y={y} className="z-12 bg-marigold">
        {formatTime(now)}
      </AxisPlate>
    </>
  )
}

/** A time on the scale that is not a whole hour: now, or where a post would land. */
function AxisPlate({ y, className, children }: { y: number; className: string; children: ReactNode }) {
  return (
    <span
      aria-hidden
      className={clsx('type-narrow pointer-events-none absolute flex h-4.5 -translate-y-1/2 items-center rounded-slab px-1 text-xs font-bold whitespace-nowrap', className)}
      style={{ top: y, right: `calc(100% - ${AXIS - 2}px)` }}
    >
      {children}
    </span>
  )
}

/** Exactly where the post would go. With the keyboard nothing floats, so the slab itself is drawn here. */
function Landing({
  ref,
  drag,
  at,
  refused,
  scale,
  column,
  columnWidth,
  channels,
}: {
  ref: RefObject<HTMLDivElement | null>
  drag: Drag
  at: number
  refused: string | null
  scale: Scale
  column: number
  columnWidth: number
  channels: ChannelMap
}) {
  const y = yAt(scale, minutesOf(at))
  const width = columnWidth - GUTTER * 2
  return (
    <>
      <AxisPlate y={y} className={clsx('z-15 text-white', refused ? 'bg-brick' : 'bg-ink')}>
        {formatTime(at)}
      </AxisPlate>
      <span aria-hidden className={clsx('pointer-events-none absolute z-3 h-0.5 -translate-y-1/2', refused ? 'bg-brick' : 'bg-ink')} style={{ top: y, left: AXIS, width: column * columnWidth }} />
      <div
        aria-hidden
        ref={ref}
        className={clsx('pointer-events-none absolute z-15 scroll-mt-14 scroll-mb-4 overflow-hidden rounded-slab outline-2', refused ? 'bg-brick-wash outline-brick' : 'bg-pine-wash outline-ink')}
        style={{ top: y, left: AXIS + column * columnWidth + GUTTER, width, height: SLAB_HEIGHT + 16 }}
      >
        {drag.by === 'keyboard' ? (
          <div className={clsx('h-full', refused ? 'text-brick-deep' : 'bg-pine text-white')}>
            <SlabFace post={drag.post} channels={channels} width={width} height={SLAB_HEIGHT + 16} time={formatTime(at)} refused={refused} />
          </div>
        ) : null}
      </div>
    </>
  )
}
