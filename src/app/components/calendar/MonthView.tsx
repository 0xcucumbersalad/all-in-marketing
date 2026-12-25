import { useDroppable } from '@dnd-kit/core'
import clsx from 'clsx'
import { format } from 'date-fns'
import { Plus } from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'
import { Link } from 'react-router'
import type { Post } from '@shared/contract'
import { formatTime } from '@/lib/format'
import { addDays, minutesOf, openingTime, sameDay, timeOn, whyRefused } from './dates'
import { useInnerSize } from './hooks'
import type { ChannelMap } from './posts'
import { ROW_HEIGHT } from './scale'
import { Slab, SlabFace } from './Slab'
import type { Drag } from './useCalendarDrag'
import type { ViewProps } from './WeekView'

const HEAD = 30
const DATE_LINE = 28
const ROW = ROW_HEIGHT + 2
/** Room for the date, two posts and "3 more". */
const MIN_CELL = DATE_LINE + ROW * 3

interface MonthProps extends ViewProps {
  /** Any day in the month being shown. */
  date: Date
  onOpenDay: (day: Date) => void
  onOpenWeek: (day: Date) => void
}

export function MonthView({ date, range, posts, channels, now, drag, surface, openId, onOpen, onOpenDay, onOpenWeek, onWrite }: MonthProps) {
  const scroller = useRef<HTMLDivElement>(null)
  const grid = useRef<HTMLDivElement>(null)
  const { width, height } = useInnerSize(scroller)
  const { setNodeRef } = useDroppable({ id: 'month' })
  const weeks = range.days.length / 7
  const cellHeight = Math.max(MIN_CELL, Math.floor((height - HEAD) / weeks))
  const cellWidth = width / 7
  const rows = Math.max(1, Math.floor((cellHeight - DATE_LINE - 2) / ROW))

  useLayoutEffect(() => {
    surface.current = {
      slabWidth: Math.max(150, cellWidth - 6),
      timeAt: ({ pointer, middle }, post) => {
        const frame = scroller.current?.getBoundingClientRect()
        const area = grid.current?.getBoundingClientRect()
        if (!frame || !area || pointer.x < area.left || pointer.x >= area.right || pointer.y < Math.max(frame.top + HEAD, area.top) || pointer.y >= Math.min(frame.bottom, area.bottom)) return null
        const column = Math.min(6, Math.max(0, Math.floor((middle - area.left) / cellWidth)))
        const day = range.days[Math.floor((pointer.y - area.top) / cellHeight) * 7 + column]
        if (!day) return null
        if (post.scheduledAt === null) return openingTime(day, now)
        return sameDay(day, post.scheduledAt) ? post.scheduledAt : timeOn(day, minutesOf(post.scheduledAt))
      },
    }
    return () => {
      surface.current = null
    }
  }, [cellHeight, cellWidth, range, surface, now])

  return (
    <div ref={scroller} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain bg-surface">
      <div className="sticky top-0 z-25 grid grid-cols-7 border-b border-line-strong bg-surface" style={{ height: HEAD }}>
        {range.days.slice(0, 7).map((day) => (
          <span key={day.getDay()} className="type-narrow border-l border-line px-2 pt-1.5 font-semibold first:border-l-0">
            {format(day, 'EEEE')}
          </span>
        ))}
      </div>
      <div ref={setNodeRef}>
        <div ref={grid} className="grid grid-cols-7">
          {range.days.map((day, index) => (
            <DayCell
              key={day.getTime()}
              day={day}
              outside={day.getMonth() !== date.getMonth()}
              firstColumn={index % 7 === 0}
              posts={posts.filter((post) => sameDay(post.scheduledAt!, day))}
              rows={rows}
              height={cellHeight}
              width={cellWidth}
              channels={channels}
              now={now}
              drag={drag?.target && sameDay(drag.target.at, day) ? drag : null}
              openId={openId}
              onOpen={onOpen}
              onOpenDay={onOpenDay}
              onOpenWeek={onOpenWeek}
              onWrite={onWrite}
            />
          ))}
        </div>
      </div>
    </div>
  )
}

interface DayCellProps {
  day: Date
  outside: boolean
  firstColumn: boolean
  posts: Post[]
  rows: number
  height: number
  width: number
  channels: ChannelMap
  now: number
  /** Set while a post is held over this day. */
  drag: Drag | null
  openId: string | null
  onOpen: (post: Post) => void
  onOpenDay: (day: Date) => void
  onOpenWeek: (day: Date) => void
  onWrite: (at: number) => void
}

function DayCell({ day, outside, firstColumn, posts, rows, height, width, channels, now, drag, openId, onOpen, onOpenDay, onOpenWeek, onWrite }: DayCellProps) {
  const today = sameDay(day, now)
  const past = addDays(day, 1).getTime() <= now
  const at = openingTime(day, now)
  const canWrite = whyRefused(at, now) === null
  const shown = posts.length > rows ? posts.slice(0, rows - 1) : posts
  const hidden = posts.length - shown.length
  const refused = drag?.target?.refused ?? null
  const landing = useRef<HTMLDivElement>(null)
  const landingHere = drag?.by === 'keyboard'
  useLayoutEffect(() => {
    if (landingHere) landing.current?.scrollIntoView({ block: 'nearest' })
  }, [landingHere])

  return (
    <section
      aria-label={format(day, 'EEEE d MMMM')}
      aria-current={today ? 'date' : undefined}
      data-day={day.getTime()}
      onClick={(event) => {
        if (canWrite && !(event.target as Element).closest('button, a')) onWrite(at)
      }}
      className={clsx('group relative min-w-0 border-b border-line', !firstColumn && 'border-l', refused ? 'bg-brick-wash' : drag ? 'bg-pine-wash' : past && 'bg-sunken', canWrite && 'cursor-pointer')}
      style={{ height }}
    >
      <div className="flex items-center justify-between px-1" style={{ height: DATE_LINE }}>
        <button
          type="button"
          onClick={() => onOpenWeek(day)}
          aria-label={`Open the week of ${format(day, 'd MMMM')}`}
          className={clsx('type-title h-5.5 rounded-slab px-1.5 hover:outline-2 hover:outline-line-strong', today ? 'bg-marigold' : (outside || past) && 'text-muted', outside && 'font-normal')}
        >
          {today ? `Today, ${format(day, 'd')}` : format(day, day.getDate() === 1 ? 'd MMM' : 'd')}
        </button>
        {canWrite ? (
          <Link
            to={`/compose?at=${at}`}
            aria-label={`Write a post for ${format(day, 'EEEE d MMMM')}`}
            title="Write a post for this day"
            className="flex size-6 items-center justify-center rounded-control text-muted opacity-0 group-hover:opacity-100 hover:bg-ink/10 focus-visible:opacity-100"
          >
            <Plus size={15} aria-hidden />
          </Link>
        ) : null}
      </div>
      <ol className="flex flex-col gap-0.5 px-0.75">
        {shown.map((post) => (
          <li key={post.id}>
            <Slab post={post} channels={channels} open={openId === post.id} onOpen={onOpen} className="relative w-full overflow-hidden">
              <SlabFace post={post} channels={channels} width={width} height={ROW_HEIGHT} />
            </Slab>
          </li>
        ))}
      </ol>
      {hidden > 0 ? (
        <button type="button" onClick={() => onOpenDay(day)} className="type-narrow mx-0.75 mt-0.5 rounded-slab px-1.5 text-sm font-semibold hover:bg-ink/8" style={{ height: ROW_HEIGHT }}>
          {hidden} more
        </button>
      ) : null}
      {drag ? (
        <div ref={landing} aria-hidden className={clsx('pointer-events-none absolute inset-0 z-15 flex flex-col justify-end p-0.75 outline-2 -outline-offset-2', refused ? 'outline-brick' : 'outline-ink')}>
          {landingHere ? (
            <div className={clsx('rounded-slab', refused ? 'bg-brick-wash text-brick-deep' : 'bg-pine text-white')}>
              <SlabFace post={drag.post} channels={channels} width={width} height={ROW_HEIGHT} time={formatTime(drag.target!.at)} refused={refused} />
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
