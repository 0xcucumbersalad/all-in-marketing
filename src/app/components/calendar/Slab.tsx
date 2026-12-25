import { useDraggable } from '@dnd-kit/core'
import clsx from 'clsx'
import type { CSSProperties, KeyboardEvent, ReactNode } from 'react'
import type { Post } from '@shared/contract'
import type { PlatformId } from '@shared/platforms'
import { MediaThumb } from '@/components/MediaThumb'
import { PlatformMark } from '@/components/platform'
import type { Tone } from '@/components/ui/feedback'
import { formatTime } from '@/lib/format'
import { isEditable } from '@/lib/status'
import { type ChannelMap, describePost, excerpt, noteOf, platformsOf, toneOf } from './posts'
import { SLAB_HEIGHT } from './scale'

/** Solid, so that a week can be read from across the room. Published is grey: nothing left to do. */
export const slabTone: Record<Tone, string> = {
  neutral: 'bg-surface text-ink ring-1 ring-inset ring-line-strong',
  booked: 'bg-pine text-white',
  live: 'bg-marigold text-ink',
  done: 'bg-line text-ink',
  failed: 'bg-brick text-white',
  check: 'bg-plum text-white',
}

const LINE = 16
const PADDING = 4
const THUMB_WIDTH = 38
const MARK = 10
/** As many marks as fit beside the longest time, "12:30 pm". */
const marksThatFit = (width: number) => Math.max(1, Math.floor((width - 14 - 56) / (MARK + 3)))

/** The height at which a slab of this width shows a fair part of its post. */
export function wantedHeight(post: Post, channels: ChannelMap, width: number): number {
  const beside = post.media.length > 0 ? THUMB_WIDTH + 6 : 0
  const perLine = Math.max(8, (width - 14 - beside) / 5.9)
  const lines = Math.min(4, Math.max(post.media.length > 0 ? 3 : 1, Math.ceil(excerpt(post).length / perLine)))
  return PADDING * 2 + LINE * (1 + lines + (noteOf(post, channels) ? 1 : 0))
}

/** Marks on a white plate, because brand colours vanish on a coloured slab. */
export function Marks({ platforms, size = 11, max = 5 }: { platforms: PlatformId[]; size?: number; max?: number }) {
  if (platforms.length === 0) return null
  const shown = platforms.length > max ? platforms.slice(0, Math.max(1, max - 1)) : platforms
  return (
    <span className="flex shrink-0 items-center gap-0.75 rounded-slab bg-surface p-0.5 text-ink">
      {shown.map((platform) => (
        <PlatformMark key={platform} platform={platform} size={size} />
      ))}
      {shown.length < platforms.length ? <span className="type-narrow text-xs leading-none font-semibold">+{platforms.length - shown.length}</span> : null}
    </span>
  )
}

interface SlabFaceProps {
  post: Post
  channels: ChannelMap
  width: number
  height: number
  /** Replaces the post's own time while it is being moved. */
  time?: string
  /** Why it cannot be dropped where it is held. */
  refused?: string | null
}

/** What a slab looks like at a given size. */
export function SlabFace({ post, channels, width, height, time, refused }: SlabFaceProps) {
  const note = noteOf(post, channels)
  const when = refused ?? time ?? (post.scheduledAt === null ? 'Draft' : formatTime(post.scheduledAt))
  if (height < SLAB_HEIGHT) {
    return (
      <span className="type-narrow block truncate px-1.5 text-sm" style={{ lineHeight: `${height}px` }}>
        <span className="font-bold">{refused ? `${when}.` : when}</span> {note ? <span className="font-bold">{note}. </span> : null}
        {excerpt(post)}
      </span>
    )
  }
  const lines = Math.floor((height - PADDING * 2) / LINE) - 1
  const thumb = post.media[0]
  const roomForThumb = thumb && lines >= 3 && width >= 100
  return (
    <span className="block overflow-hidden px-1.75 py-1 text-left" style={{ height }}>
      <span className="flex h-4 items-center justify-between gap-1">
        <span className="type-narrow text-sm font-bold whitespace-nowrap">{when}</span>
        {refused || (time && time.length > 8) ? null : <Marks platforms={platformsOf(post, channels)} size={MARK} max={marksThatFit(width)} />}
      </span>
      <span className="block overflow-hidden" style={{ height: lines * LINE }}>
        {roomForThumb ? (
          <span className="float-right mt-1 ml-1.5 block overflow-hidden rounded-slab" style={{ width: THUMB_WIDTH, height: LINE * 3 - 6 }}>
            <MediaThumb media={thumb} />
          </span>
        ) : null}
        {note ? <span className="type-narrow block truncate text-sm leading-4 font-bold">{note}</span> : null}
        <span className="type-narrow line-clamp-(--lines) text-sm leading-4 break-words" style={{ '--lines': lines - (note ? 1 : 0) } as CSSProperties}>
          {excerpt(post)}
        </span>
      </span>
    </span>
  )
}

export interface SlabProps {
  post: Post
  channels: ChannelMap
  /** Its details are showing. */
  open: boolean
  onOpen: (post: Post) => void
  /** Only opens, never moves. */
  still?: boolean
  className?: string
  style?: CSSProperties
  children: ReactNode
}

/** A post on the calendar or in the drafts: press to open, drag to move. Marks itself with data-post for the details to point at. */
export function Slab({ post, channels, open, onOpen, still, className, style, children }: SlabProps) {
  const movable = isEditable(post.status) && !still
  const { setNodeRef, listeners, attributes, isDragging } = useDraggable({ id: post.id, data: { post }, disabled: !movable })
  return (
    <button
      ref={setNodeRef}
      type="button"
      data-post={post.id}
      aria-label={describePost(post, channels)}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-describedby={movable ? attributes['aria-describedby'] : undefined}
      {...(movable ? listeners : {})}
      // Firefox presses a button on Space even when keydown was used to pick it up.
      onKeyUp={(event: KeyboardEvent) => movable && event.key === ' ' && event.preventDefault()}
      onClick={() => onOpen(post)}
      onContextMenu={(event) => isDragging && event.preventDefault()}
      style={style}
      className={clsx(
        'block touch-manipulation rounded-slab text-left transition-colors duration-500 select-none focus-visible:z-20 focus-visible:outline-ink',
        slabTone[toneOf(post)],
        movable ? 'cursor-grab hover:outline-2 hover:outline-offset-1 hover:outline-line-strong' : 'hover:outline-2 hover:outline-offset-1 hover:outline-line-strong',
        open ? 'z-20' : 'z-5',
        open && 'outline-2 outline-offset-1 outline-ink!',
        isDragging && 'opacity-40',
        className,
      )}
    >
      {children}
    </button>
  )
}
