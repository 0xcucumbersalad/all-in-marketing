import { type DragEndEvent, type DragStartEvent, KeyboardSensor, MouseSensor, TouchSensor, useSensor, useSensors } from '@dnd-kit/core'
import { getEventCoordinates } from '@dnd-kit/utilities'
import { useEffect, useRef, useState } from 'react'
import type { Post } from '@shared/contract'
import { formatDayTime } from '@/lib/format'
import { dayTimeInSentence, openingTime, stepTime, type View, type VisibleRange, whyRefused } from './dates'
import { excerpt } from './posts'

export interface Target {
  at: number
  /** Why letting go here does nothing. */
  refused: string | null
}

export interface Drag {
  post: Post
  by: 'pointer' | 'keyboard'
  /** Null while outside the calendar. */
  target: Target | null
}

/** Where the pointer is, and with it the middle and the top of the slab hanging from it. */
export interface Held {
  pointer: { x: number; y: number }
  middle: number
  top: number
}

/** How far left of the pointer a slab hangs that has another shape than what was picked up. */
export const HANG = 24

/** The view on screen, asked what time a point stands for. */
export interface Surface {
  slabWidth: number
  /** Null when the pointer is outside. The day is the one most of the held slab is over. */
  timeAt: (held: Held, post: Post) => number | null
}

/** Drafts and month rows are shaped unlike the slab that is dropped, so that hangs from the pointer. */
export const hangs = (post: Post, view: View) => post.scheduledAt === null || view === 'month'

interface Options {
  view: View
  range: VisibleRange
  now: number
  onDrop: (post: Post, at: number) => void
}

const postOf = (event: { active: DragStartEvent['active'] }) => (event.active.data.current as { post: Post }).post

/**
 * Moving posts in time. dnd-kit does the picking up, scrolling and cancelling;
 * the time comes from the view's own scale, not from drop zones, so that it can
 * be shown to the quarter hour while dragging.
 */
export function useCalendarDrag({ view, range, now, onDrop }: Options) {
  const [drag, setDrag] = useState<Drag | null>(null)
  const [landed, setLanded] = useState(false)
  const [spoken, setSpoken] = useState('')
  const surface = useRef<Surface | null>(null)
  const live = useRef<Drag | null>(null)
  const pointer = useRef({ x: 0, y: 0 })
  /** From the slab's top left corner to the pointer. */
  const grip = useRef({ x: 0, y: 0 })

  // A slab that changes day is a new element there, and takes the focus along.
  const refocus = useRef<string | null>(null)
  useEffect(() => {
    if (!refocus.current || document.activeElement !== document.body) return
    const slab = document.querySelector<HTMLElement>(`[data-post="${refocus.current}"]`)
    slab?.focus()
    if (slab) refocus.current = null
  })

  const update = (next: Drag | null) => {
    live.current = next
    setDrag(next)
  }

  const aim = (at: number | null) => {
    const current = live.current
    if (!current || (current.target?.at ?? null) === at) return
    const target = at === null ? null : { at, refused: whyRefused(at, now) }
    update({ ...current, target })
    if (current.by === 'keyboard' && target) setSpoken(`${formatDayTime(target.at)}.${target.refused ? ` Cannot drop here, ${target.refused}.` : ''}`)
  }

  const follow = () => {
    const current = live.current
    if (current?.by !== 'pointer' || !surface.current) return
    const { x, y } = pointer.current
    const held = { pointer: { x, y }, middle: x - grip.current.x + surface.current.slabWidth / 2, top: y - grip.current.y }
    aim(surface.current.timeAt(held, current.post))
  }

  // Outside dnd-kit's events, because those stay silent when the scale itself changes under a still pointer.
  const followLatest = useRef(follow)
  followLatest.current = follow
  const dragging = drag?.by === 'pointer'
  useEffect(() => {
    if (!dragging) return
    const onMove = (event: Event) => {
      const point = getEventCoordinates(event)
      if (point) pointer.current = point
      followLatest.current()
    }
    const onScroll = () => followLatest.current()
    window.addEventListener('mousemove', onMove, true)
    window.addEventListener('touchmove', onMove, true)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('mousemove', onMove, true)
      window.removeEventListener('touchmove', onMove, true)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [dragging])

  const step = (event: KeyboardEvent) => {
    const current = live.current
    if (!current?.target) return undefined
    const next = stepTime(view, event.key, current.target.at, range)
    if (next !== null) {
      event.preventDefault()
      aim(next)
    }
    return undefined
  }

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    // Hold to drag, so that a swipe still scrolls.
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
    // Enter opens the post, so only Space picks it up.
    useSensor(KeyboardSensor, { coordinateGetter: step, keyboardCodes: { start: ['Space'], end: ['Space', 'Enter'], cancel: ['Escape', 'Tab'] } }),
  )

  /** Where the keyboard starts from: the post's own time, or the first free day on screen. */
  const startingTime = (post: Post): number => {
    if (post.scheduledAt !== null && post.scheduledAt >= range.from && post.scheduledAt < range.to) return post.scheduledAt
    const day = range.days.find((candidate) => whyRefused(openingTime(candidate, now), now) === null)
    return openingTime(day ?? range.days[0]!, now)
  }

  const onDragStart = (event: DragStartEvent) => {
    const post = postOf(event)
    setLanded(false)
    refocus.current = null
    const point = getEventCoordinates(event.activatorEvent)
    if (!point) {
      const at = startingTime(post)
      update({ post, by: 'keyboard', target: { at, refused: whyRefused(at, now) } })
      setSpoken(`Picked up “${excerpt(post, 40)}”, now ${dayTimeInSentence(at)}. Use the arrow keys to move it, Space to drop, Escape to cancel.`)
      return
    }
    const slab = document.querySelector(`[data-post="${post.id}"]`)?.getBoundingClientRect()
    pointer.current = point
    grip.current = slab && !hangs(post, view) ? { x: point.x - slab.left, y: point.y - slab.top } : { x: HANG, y: 0 }
    update({ post, by: 'pointer', target: null })
    follow()
  }

  const onDragEnd = (_event: DragEndEvent) => {
    const current = live.current
    update(null)
    if (!current) return
    const { post, by, target } = current
if (!target || target.at === post.scheduledAt) return setSpoken('Not moved.')
    if (target.refused) return setSpoken(`Not moved, ${target.refused}.`)
    setLanded(true)
    setSpoken(`Dropped, ${dayTimeInSentence(target.at)}.`)
    if (by === 'keyboard') refocus.current = post.id
    onDrop(post, target.at)
  }

  const onDragCancel = () => {
    update(null)
    setSpoken('Canceled. The post was not moved.')
  }

  return {
    drag,
    /** The last drag ended somewhere, so the held slab should not fly back. */
    landed,
    spoken,
    surface,
    follow,
    context: { sensors, onDragStart, onDragEnd, onDragCancel },
  }
}

/** dnd-kit's own announcements are off; `spoken` is read out instead, as it knows the time. */
const nothing = () => undefined
export const silent = { onDragStart: nothing, onDragOver: nothing, onDragEnd: nothing, onDragCancel: nothing }
export const instructions = { draggable: 'Press Enter to open. Press Space to pick up and move with the arrow keys.' }
