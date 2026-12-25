import clsx from 'clsx'
import { type ReactNode, useState } from 'react'
import type { Media } from '@shared/contract'
import { MediaThumb } from '@/components/MediaThumb'

// How each platform lays out and crops media in its feed.
// Bluesky: github.com/bluesky-social/social-app, src/components/images.
// Instagram: a carousel is cropped to the shape of its first item (Meta's content publishing guide).
// X and Facebook do not document theirs, so these follow what their feeds show.

const shapeOf = ({ width, height }: Media) => (width && height ? width / height : 1)
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

function Tile({ media, ratio, className, children }: { media: Media; ratio?: number; className?: string; children?: ReactNode }) {
  return (
    <span className={clsx('relative block min-h-0 min-w-0 overflow-hidden', className)} style={ratio ? { aspectRatio: ratio } : undefined}>
      {/* Out of the flow, so the picture never stretches its box. */}
      <MediaThumb media={media} className="absolute! inset-0" />
      {children}
    </span>
  )
}

/** One item as is, two side by side, three as one tall and two stacked, four in a grid. */
export function XMedia({ media }: { media: Media[] }) {
  const [first, ...rest] = media.slice(0, 4)
  if (!first) return null
  const frame = 'overflow-hidden rounded-panel border border-line'
  if (rest.length === 0) return <Tile media={first} ratio={clamp(shapeOf(first), 3 / 4, 2)} className={frame} />
  return (
    <div className={clsx(frame, 'grid aspect-video grid-cols-2 gap-0.5', rest.length > 1 && 'grid-rows-2')}>
      <Tile media={first} className={rest.length === 2 ? 'row-span-2' : undefined} />
      {rest.map((item) => (
        <Tile key={item.id} media={item} />
      ))}
    </div>
  )
}

export function BlueskyMedia({ media }: { media: Media[] }) {
  const [first, ...rest] = media.slice(0, 4)
  if (!first) return null
  if (rest.length === 0) {
    // Tall pictures stay whole and get narrower, because the box is never taller than it is wide.
    const shape = Math.max(shapeOf(first), 1 / 2)
    return (
      <div style={{ width: `${Math.min(1, shape) * 100}%` }}>
        <Tile media={first} ratio={shape} className="rounded-panel border border-line" />
      </div>
    )
  }
  if (rest.length === 3) {
    return (
      <div className="grid grid-cols-2 gap-1 overflow-hidden rounded-panel">
        {[first, ...rest].map((item) => (
          <Tile key={item.id} media={item} ratio={1.5} />
        ))}
      </div>
    )
  }
  return (
    <div className={clsx('grid grid-cols-2 gap-1 overflow-hidden rounded-panel', rest.length === 2 && 'grid-rows-2')}>
      <Tile media={first} ratio={1} className={rest.length === 2 ? 'row-span-2' : undefined} />
      {rest.map((item) => (
        <Tile key={item.id} media={item} ratio={rest.length === 1 ? 1 : undefined} />
      ))}
    </div>
  )
}

export function FacebookMedia({ media }: { media: Media[] }) {
  const [first, ...rest] = media
  if (!first) return null
  if (rest.length === 0) return <Tile media={first} ratio={clamp(shapeOf(first), 4 / 5, 2)} />
  if (rest.length === 1) {
    const wide = shapeOf(first) > 1.2
    return (
      <div className={clsx('grid gap-0.5', !wide && 'grid-cols-2')}>
        {media.map((item) => (
          <Tile key={item.id} media={item} ratio={wide ? 2 : 1 / 2} />
        ))}
      </div>
    )
  }
  if (rest.length > 3) {
    const hidden = media.length - 5
    return (
      <div className="grid grid-cols-6 gap-0.5">
        {media.slice(0, 5).map((item, index) => (
          <Tile key={item.id} media={item} ratio={1} className={index < 2 ? 'col-span-3' : 'col-span-2'}>
            {index === 4 && hidden > 0 ? <span className="absolute inset-0 flex items-center justify-center bg-ink/60 text-xl font-semibold text-white">+{hidden}</span> : null}
          </Tile>
        ))}
      </div>
    )
  }
  return (
    <div className={clsx('grid gap-0.5', rest.length === 2 ? 'grid-cols-2' : 'grid-cols-3')}>
      <Tile media={first} ratio={rest.length === 2 ? 2 : 3 / 2} className="col-span-full" />
      {rest.map((item) => (
        <Tile key={item.id} media={item} ratio={1} />
      ))}
    </div>
  )
}

/** A swipeable row. Every item takes the shape of the first. */
export function InstagramMedia({ media }: { media: Media[] }) {
  const [current, setCurrent] = useState(0)
  const [first] = media
  if (!first) return <p className="flex aspect-square items-center justify-center bg-sunken px-6 text-center text-muted">An image or video goes here. Instagram does not take posts without one.</p>
  // A lone video is a reel, which the feed shows as 4:5.
  const ratio = media.length === 1 && first.kind === 'video' ? 4 / 5 : clamp(shapeOf(first), 4 / 5, 1.91)
  if (media.length === 1) return <Tile media={first} ratio={ratio} />
  const shown = Math.min(current, media.length - 1)
  return (
    <div className="relative">
      <div
        tabIndex={0}
        role="group"
        aria-label={`Carousel, ${media.length} items`}
        onScroll={({ currentTarget }) => setCurrent(Math.round(currentTarget.scrollLeft / currentTarget.clientWidth))}
        className="flex snap-x snap-mandatory overflow-x-auto -outline-offset-2 [scrollbar-width:none]"
      >
        {media.map((item) => (
          <Tile key={item.id} media={item} ratio={ratio} className="w-full shrink-0 snap-center" />
        ))}
      </div>
      <span className="absolute top-2.5 right-2.5 rounded-full bg-ink/75 px-2 py-0.5 text-xs text-white">
        {shown + 1}/{media.length}
      </span>
      <span aria-hidden className="flex justify-center gap-1 pt-2">
        {media.map((item, index) => (
          <span key={item.id} className={clsx('size-1.5 rounded-full', index === shown ? 'bg-ink' : 'bg-line')} />
        ))}
      </span>
    </div>
  )
}

/** One item in its own shape. More sit in a row at one height, running off the edge. */
export function ThreadsMedia({ media }: { media: Media[] }) {
  const [first] = media
  if (!first) return null
  if (media.length === 1) {
    const shape = clamp(shapeOf(first), 1 / 2, 2)
    return (
      <div style={{ width: `${Math.min(1, shape * 1.1) * 100}%` }}>
        <Tile media={first} ratio={shape} className="rounded-panel border border-line" />
      </div>
    )
  }
  return (
    <div tabIndex={0} role="group" aria-label={`Media, ${media.length} items`} className="-mr-3 flex gap-1.5 overflow-x-auto pr-3 [scrollbar-width:none]">
      {media.map((item) => (
        <span key={item.id} className="h-52 shrink-0">
          <Tile media={item} ratio={clamp(shapeOf(item), 1 / 2, 2)} className="h-full rounded-panel border border-line" />
        </span>
      ))}
    </div>
  )
}
