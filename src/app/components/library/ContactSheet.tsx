import clsx from 'clsx'
import { type ComponentProps, type KeyboardEvent, type ReactNode, useState } from 'react'
import type { Media } from '@shared/contract'
import { Skeleton } from '@/components/ui/feedback'

/** Spread onto the one focusable element in each tile. */
export interface TileProps {
  tabIndex: number
  onFocus: () => void
  'data-tile': string
}

/** The height rows aim for. They stretch a little so each ends flush with the edge. */
const rows = {
  large: '[--row:7rem] sm:[--row:11.875rem]',
  small: '[--row:6.5rem] sm:[--row:7.5rem]',
}

const sheet = 'flex flex-wrap gap-x-2.5 gap-y-4'

interface ContactSheetProps extends Omit<ComponentProps<'ul'>, 'children'> {
  items: Media[]
  size: keyof typeof rows
  children: (item: Media, tile: TileProps) => ReactNode
}

/**
 * Pictures in rows of equal height, each as wide as its own shape asks for, so
 * a poster looks like the poster it is. One tab stop; arrow keys move inside.
 */
export function ContactSheet({ items, size, children, ...list }: ContactSheetProps) {
  const [current, setCurrent] = useState<string | null>(null)
  const tabStop = items.some((item) => item.id === current) ? current : items[0]?.id
  return (
    <ul {...list} onKeyDown={moveFocus} className={clsx(sheet, rows[size])}>
      {items.map((item) => (
        <li key={item.id} role={list.role ? 'presentation' : undefined} style={tileSize(sheetShape(item))} className="min-w-0">
          {children(item, { tabIndex: item.id === tabStop ? 0 : -1, onFocus: () => setCurrent(item.id), 'data-tile': item.id })}
        </li>
      ))}
      <Filler />
    </ul>
  )
}

export function ContactSheetSkeleton({ size }: Pick<ContactSheetProps, 'size'>) {
  return (
    <ul aria-hidden className={clsx(sheet, rows[size])}>
      {[0.8, 1, 0.8, 1.78, 1, 0.8, 1.5].map((shape, index) => (
        <li key={index} style={tileSize(shape)}>
          <div style={{ aspectRatio: shape }}>
            <Skeleton className="size-full" />
          </div>
        </li>
      ))}
      <Filler />
    </ul>
  )
}

/** Takes the free space in the last row, so its pictures stay the size of the others. */
const Filler = () => <li role="presentation" aria-hidden className="h-0 grow-[100000]" />

/** Width over height. Extremes are limited so one long screenshot cannot take over; it gets margins, never a crop. */
export const sheetShape = ({ width, height }: Pick<Media, 'width' | 'height'>) => (width && height ? Math.min(2.6, Math.max(0.5, width / height)) : 16 / 9)

/** Growing in proportion to the shape is what keeps every picture in a row the same height. */
const tileSize = (shape: number) => ({ flex: `${shape} 1 calc(${shape} * var(--row))` })

/** Focuses a file's tile, or the sheet's tab stop when that file is not in it. */
export function focusTile(id: string) {
  const tile = document.querySelector<HTMLElement>(`[data-tile="${CSS.escape(id)}"]`) ?? document.querySelector<HTMLElement>('[data-tile][tabindex="0"]')
  tile?.focus()
}

function moveFocus(event: KeyboardEvent<HTMLUListElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  const tiles = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-tile]')]
  const index = tiles.indexOf(document.activeElement as HTMLElement)
  if (index < 0) return
  const next = pickTile(event.key, tiles, index)
  if (next === undefined) return
  event.preventDefault()
  next?.focus()
}

/** Undefined when the key is not ours, null when there is nothing in that direction. */
function pickTile(key: string, tiles: HTMLElement[], index: number): HTMLElement | null | undefined {
  switch (key) {
    case 'ArrowLeft':
      return tiles[index - 1] ?? null
    case 'ArrowRight':
      return tiles[index + 1] ?? null
    case 'Home':
      return tiles[0]
    case 'End':
      return tiles.at(-1)
    case 'ArrowUp':
      return nearestInRow(tiles, index, -1)
    case 'ArrowDown':
      return nearestInRow(tiles, index, 1)
  }
}

/** The tile in the row above or below whose middle is closest. Rows hold different numbers of tiles, so columns do not line up. */
function nearestInRow(tiles: HTMLElement[], index: number, direction: 1 | -1): HTMLElement | null {
  const middle = (box: DOMRect) => box.left + box.width / 2
  const boxes = tiles.map((tile) => tile.getBoundingClientRect())
  const from = boxes[index]!
  const beyond = boxes.map((box, i) => ({ box, i })).filter(({ box }) => (box.top - from.top) * direction > 2)
  if (beyond.length === 0) return null
  const rowTop = beyond.reduce((best, { box }) => (Math.abs(box.top - from.top) < Math.abs(best - from.top) ? box.top : best), beyond[0]!.box.top)
  const row = beyond.filter(({ box }) => Math.abs(box.top - rowTop) <= 2)
  const closest = row.reduce((best, tile) => (Math.abs(middle(tile.box) - middle(from)) < Math.abs(middle(best.box) - middle(from)) ? tile : best))
  return tiles[closest.i]!
}
