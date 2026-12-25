import clsx from 'clsx'
import { format } from 'date-fns'
import { ChevronsUpDown, Plus } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import type { Post } from '@shared/contract'
import { MediaThumb } from '@/components/MediaThumb'
import { Button } from '@/components/ui/button'
import type { Tone } from '@/components/ui/feedback'
import { formatDay, formatTime } from '@/lib/format'
import { addDays, openingTime, sameDay, type VisibleRange, whyRefused } from './dates'
import { type ChannelMap, describePost, excerpt, noteOf, platformsOf, toneOf } from './posts'
import { Marks, slabTone } from './Slab'

interface AgendaProps {
  range: VisibleRange
  /** A day of this week that has passed unfolds the ones that have. */
  date: Date
  posts: Post[]
  channels: ChannelMap
  now: number
  onOpen: (post: Post) => void
  onNextWeek: () => void
}

/**
 * The week for a phone: every day in turn, with a strip on top to jump between
 * them. Days that have passed are folded away, so it opens at today.
 */
export function Agenda({ range, date, posts, channels, now, onOpen, onNextWeek }: AgendaProps) {
  const list = useRef<HTMLDivElement>(null)
  const strip = useRef<HTMLDivElement>(null)
  const earlier = range.to > now ? range.days.filter((day) => addDays(day, 1).getTime() <= now) : []
  const asked = earlier.find((day) => sameDay(day, date))
  const [folded, setFolded] = useState(!asked)
  const days = folded ? range.days.slice(earlier.length) : range.days
  const [current, setCurrent] = useState((asked ?? days[0]!).getTime())
  const [jump, setJump] = useState<number | null>(asked?.getTime() ?? null)
  const jumping = useRef(false)
  const sectionOf = (day: number) => list.current?.querySelector(`[data-day="${day}"]`)

  const jumpTo = (day: number) => {
    if (earlier.some((other) => other.getTime() === day)) setFolded(false)
    setCurrent(day)
    setJump(day)
  }
  useEffect(() => {
    if (jump === null) return
    // The last days cannot reach the top, so the strip keeps the day that was tapped until the next swipe.
    jumping.current = true
    const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
    sectionOf(jump)?.scrollIntoView({ block: 'start', behavior })
    setJump(null)
  }, [jump])

  useEffect(() => {
    const onSwipe = () => {
      jumping.current = false
    }
    const onScroll = () => {
      if (jumping.current) return
      const edge = (strip.current?.getBoundingClientRect().bottom ?? 0) + 8
      const passed = days.filter((day) => (sectionOf(day.getTime())?.getBoundingClientRect().top ?? Infinity) <= edge)
      setCurrent((passed.at(-1) ?? days[0]!).getTime())
    }
    window.addEventListener('touchmove', onSwipe, { passive: true })
    window.addEventListener('wheel', onSwipe, { passive: true })
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      window.removeEventListener('touchmove', onSwipe)
      window.removeEventListener('wheel', onSwipe)
      window.removeEventListener('scroll', onScroll)
    }
  }, [range.from, days.length])

  const earlierPosts = posts.filter((post) => earlier.some((day) => sameDay(day, post.scheduledAt!)))

  return (
    <div className="bg-surface">
      <div ref={strip} className="sticky top-13 z-20 grid grid-cols-7 border-b border-line-strong bg-surface">
        {range.days.map((day) => {
          const today = sameDay(day, now)
          const tones = posts.filter((post) => sameDay(post.scheduledAt!, day)).map(toneOf)
          const isCurrent = day.getTime() === current
          return (
            <button
              key={day.getTime()}
              type="button"
              aria-label={`${format(day, 'EEEE d MMMM')}, ${tones.length === 1 ? '1 post' : `${tones.length} posts`}`}
              aria-current={today ? 'date' : undefined}
              onClick={() => jumpTo(day.getTime())}
              className={clsx('flex h-15 flex-col items-center gap-0.5 border-b-3 pt-1.5 focus-visible:-outline-offset-2', today ? 'bg-marigold' : day.getTime() < now && 'bg-sunken text-muted', isCurrent ? 'border-ink' : 'border-transparent')}
            >
              <span className="type-narrow text-xs">{format(day, 'EEE')}</span>
              <span className="type-title text-lg leading-none">{format(day, 'd')}</span>
              <StateBars tones={tones} />
            </button>
          )
        })}
      </div>

      <div ref={list}>
        {folded && earlier.length > 0 ? (
          <button type="button" onClick={() => setFolded(false)} className="flex h-11 w-full items-center gap-2 border-b border-line bg-sunken px-4 text-left font-semibold text-muted focus-visible:-outline-offset-2">
            <ChevronsUpDown size={15} aria-hidden />
            Earlier this week
            <span className="font-normal">{earlierPosts.length === 1 ? '1 post' : `${earlierPosts.length} posts`}</span>
          </button>
        ) : null}
        {days.map((day) => (
          <AgendaDay key={day.getTime()} day={day} posts={posts.filter((post) => sameDay(post.scheduledAt!, day))} channels={channels} now={now} onOpen={onOpen} />
        ))}
      </div>
      <div className="px-4 py-5">
        <Button onClick={onNextWeek}>Next week</Button>
      </div>
    </div>
  )
}

const barTone: Record<Tone, string> = { neutral: 'bg-line', booked: 'bg-pine', live: 'bg-marigold-deep', done: 'bg-line-strong', failed: 'bg-brick', check: 'bg-plum' }

function StateBars({ tones }: { tones: Tone[] }) {
  return (
    <span aria-hidden className="mt-1 flex h-1 gap-0.5">
      {tones.slice(0, 4).map((tone, index) => (
        <span key={index} className={clsx('w-2', barTone[tone])} />
      ))}
    </span>
  )
}

function AgendaDay({ day, posts, channels, now, onOpen }: { day: Date; posts: Post[]; channels: ChannelMap; now: number; onOpen: (post: Post) => void }) {
  const today = sameDay(day, now)
  const past = addDays(day, 1).getTime() <= now
  const at = openingTime(day, now)
  const upNext = posts.findIndex((post) => post.scheduledAt! > now)
  const nowBefore = today ? (upNext === -1 ? posts.length : upNext) : -1
  return (
    <section data-day={day.getTime()} aria-labelledby={`day-${day.getTime()}`} className={clsx('scroll-mt-28 border-b border-line px-4 pt-2 pb-3', past && 'bg-sunken')}>
      <div className="flex min-h-11 items-center justify-between">
        <h2 id={`day-${day.getTime()}`} className={clsx('text-lg font-semibold', past && 'text-muted')}>
          {today ? `Today, ${format(day, 'EEE d MMM')}` : formatDay(day) === 'Tomorrow' ? `Tomorrow, ${format(day, 'EEE d MMM')}` : format(day, 'EEEE d MMM')}
        </h2>
        {whyRefused(at, now) === null ? (
          <Link to={`/compose?at=${at}`} aria-label={`Write a post for ${format(day, 'EEEE d MMMM')}`} className="-mr-2.5 flex size-11 items-center justify-center rounded-control text-muted">
            <Plus size={20} aria-hidden />
          </Link>
        ) : null}
      </div>
      {posts.length === 0 && !today ? <p className="text-muted">{past ? 'Nothing went out.' : 'Nothing booked.'}</p> : null}
      <ol className="flex flex-col gap-1.5">
        {posts.map((post, index) => (
          <li key={post.id} className="flex flex-col gap-1.5">
            {index === nowBefore ? <NowMark now={now} /> : null}
            <AgendaRow post={post} channels={channels} onOpen={onOpen} />
          </li>
        ))}
      </ol>
      {nowBefore === posts.length ? (
        <div className={clsx(posts.length > 0 && 'mt-1.5')}>
          <NowMark now={now} />
          <p className="mt-1.5 text-muted">Nothing more booked today.</p>
        </div>
      ) : null}
    </section>
  )
}

const TIME_COLUMN = 'w-16 shrink-0'

function NowMark({ now }: { now: number }) {
  return (
    <span className="flex items-center" aria-label={`Now, ${formatTime(now)}`} role="separator">
      <span aria-hidden className="type-narrow flex h-4.5 items-center rounded-slab bg-marigold px-1 text-xs font-bold whitespace-nowrap">
        {formatTime(now)}
      </span>
      <span aria-hidden className="h-0.75 flex-1 bg-marigold" />
    </span>
  )
}

export function AgendaRow({ post, channels, onOpen }: { post: Post; channels: ChannelMap; onOpen: (post: Post) => void }) {
  const note = noteOf(post, channels)
  const thumb = post.media[0]
  return (
    <button type="button" onClick={() => onOpen(post)} aria-label={describePost(post, channels)} aria-haspopup="dialog" className="flex w-full items-start text-left">
      <span className={clsx('type-narrow pt-2 font-bold', TIME_COLUMN)}>{formatTime(post.scheduledAt!)}</span>
      <span className={clsx('flex min-w-0 flex-1 gap-2.5 rounded-slab p-2 transition-colors duration-500', slabTone[toneOf(post)])}>
        <span className="flex min-w-0 flex-1 flex-col items-start gap-1.5">
          {note ? <span className="font-bold">{note}</span> : null}
          <span className="line-clamp-2 break-words">{excerpt(post)}</span>
          <Marks platforms={platformsOf(post, channels)} size={13} />
        </span>
        {thumb ? (
          <span className="h-16 w-13 shrink-0 overflow-hidden rounded-slab">
            <MediaThumb media={thumb} />
          </span>
        ) : null}
      </span>
    </button>
  )
}
