import { closestCenter, DndContext, type DragEndEvent, DragOverlay, MouseSensor, TouchSensor, useDraggable, useDroppable, useSensor, useSensors } from '@dnd-kit/core'
import clsx from 'clsx'
import { ArrowDown, ArrowUp, GripVertical, RotateCcw, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Media } from '@shared/contract'
import { MediaThumb } from '@/components/MediaThumb'
import { IconButton } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/field'
import { formatBytes } from '@/lib/format'
import { moveMedia } from './draft'
import type { PendingUpload, Uploads } from './useUploads'

/** What is attached, in the order it will appear. */
export function MediaList({ media, uploads, onChange }: { media: Media[]; uploads: Uploads; onChange: (change: (media: Media[]) => Media[]) => void }) {
  const [dragging, setDragging] = useState<string | null>(null)
  const [moved, setMoved] = useState('')
  const list = useRef<HTMLOListElement>(null)
  const refocus = useRef<string | null>(null)
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 8 } }),
  )
  const from = media.findIndex((item) => item.id === dragging)

  // Moving a row in the page drops the focus from the button that moved it.
  useEffect(() => {
    if (refocus.current) list.current?.querySelector<HTMLElement>(`[data-move="${refocus.current}"]`)?.focus()
    refocus.current = null
  })

  const move = (index: number, to: number) => {
    onChange((current) => moveMedia(current, index, to))
    setMoved(`${media[index]?.filename} is now ${to + 1} of ${media.length}.`)
  }
  const drop = ({ active, over }: DragEndEvent) => {
    setDragging(null)
    const start = media.findIndex((item) => item.id === active.id)
    const end = media.findIndex((item) => item.id === over?.id)
    if (start >= 0 && end >= 0 && start !== end) move(start, end)
  }

  return (
    <>
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={({ active }) => setDragging(String(active.id))} onDragCancel={() => setDragging(null)} onDragEnd={drop}>
        <ol ref={list} aria-label="Media, in order" className="flex flex-col">
          {media.map((item, index) => (
            <MediaRow
              key={item.id}
              item={item}
              index={index}
              count={media.length}
              from={from}
              onMove={(to, button) => {
                refocus.current = `${button}-${item.id}`
                move(index, to)
              }}
              onRemove={() => onChange((current) => current.filter((other) => other.id !== item.id))}
              onAlt={(alt) => onChange((current) => current.map((other) => (other.id === item.id ? { ...other, alt } : other)))}
            />
          ))}
        </ol>
        <DragOverlay dropAnimation={null}>
          {from >= 0 ? (
            <span className="block size-14 rounded-slab shadow-float">
              <MediaThumb media={media[from]!} className="rounded-slab" />
            </span>
          ) : null}
        </DragOverlay>
      </DndContext>
      {uploads.items.length > 0 ? (
        <ul aria-label="Uploads" className="flex flex-col">
          {uploads.items.map((item) => (
            <UploadRow key={item.key} item={item} onRetry={() => uploads.retry(item)} onRemove={() => uploads.remove(item.key)} />
          ))}
        </ul>
      ) : null}
      <p role="status" className="sr-only">
        {moved}
      </p>
    </>
  )
}

function MediaRow({
  item,
  index,
  count,
  from,
  onMove,
  onRemove,
  onAlt,
}: {
  item: Media
  index: number
  count: number
  /** Where the row being dragged started, or -1. */
  from: number
  onMove: (to: number, button: 'up' | 'down') => void
  onRemove: () => void
  onAlt: (alt: string) => void
}) {
  const { setNodeRef: setRow, isOver } = useDroppable({ id: item.id })
  const { setNodeRef: setHandle, listeners, isDragging } = useDraggable({ id: item.id })
  const target = isOver && from !== index
  const canMove = count > 1
  return (
    <li ref={setRow} className={clsx('relative flex items-center gap-3 py-2', isDragging && 'opacity-40')}>
      {target ? <span aria-hidden className={clsx('absolute inset-x-0 h-0.5 bg-ink', from > index ? '-top-px' : '-bottom-px')} /> : null}
      <span ref={setHandle} {...(canMove ? listeners : {})} className={clsx('flex shrink-0 items-center gap-1', canMove && 'cursor-grab touch-manipulation select-none')}>
        {canMove ? <GripVertical size={14} aria-hidden className="text-muted" /> : null}
        <span className="relative size-14">
          <MediaThumb media={item} className="rounded-slab" />
          {canMove ? <span className="absolute top-0.5 left-0.5 rounded-slab bg-ink px-1 text-xs font-semibold text-white">{index + 1}</span> : null}
        </span>
      </span>
      <Field label={`Alt text for ${item.filename}`} className="min-w-0 flex-1 [&>label]:truncate [&>label]:font-normal [&>label]:text-muted">
        <Input value={item.alt} maxLength={1_000} placeholder={`Describe the ${item.kind} for people who cannot see it`} onChange={(event) => onAlt(event.target.value)} />
      </Field>
      <span className="flex shrink-0 self-end max-sm:flex-col max-sm:self-center">
        {canMove ? (
          <span className="flex">
            <MoveButton icon={ArrowUp} label={`Move ${item.filename} up`} name={`up-${item.id}`} stuck={index === 0} onClick={() => onMove(index - 1, 'up')} />
            <MoveButton icon={ArrowDown} label={`Move ${item.filename} down`} name={`down-${item.id}`} stuck={index === count - 1} onClick={() => onMove(index + 1, 'down')} />
          </span>
        ) : null}
        <IconButton icon={X} label={`Remove ${item.filename}`} onClick={onRemove} className="max-sm:self-end" />
      </span>
    </li>
  )
}

/** Stays focusable at the ends, so the keyboard does not lose its place. */
function MoveButton({ icon, label, name, stuck, onClick }: { icon: typeof ArrowUp; label: string; name: string; stuck: boolean; onClick: () => void }) {
  return <IconButton icon={icon} label={label} data-move={name} aria-disabled={stuck || undefined} onClick={stuck ? undefined : onClick} className="aria-disabled:cursor-default aria-disabled:opacity-35" />
}

function UploadRow({ item, onRetry, onRemove }: { item: PendingUpload; onRetry: () => void; onRemove: () => void }) {
  const percent = Math.round(item.progress * 100)
  return (
    <li className="flex items-center gap-3 py-2">
      <UploadThumb file={item.file} />
      <div className="min-w-0 flex-1">
        <p className="truncate">{item.file.name}</p>
        {item.error ? (
          <p role="alert" className="text-sm text-brick">
            Did not upload. {item.error}
          </p>
        ) : (
          <div className="flex items-center gap-2 text-sm text-muted">
            <span role="progressbar" aria-label={`Uploading ${item.file.name}`} aria-valuenow={percent} className="h-1.5 flex-1 overflow-hidden rounded-full bg-line">
              <span className="block h-full bg-ink" style={{ width: `${percent}%` }} />
            </span>
            {percent}% of {formatBytes(item.file.size)}
          </div>
        )}
      </div>
      {item.error ? <IconButton icon={RotateCcw} label={`Try ${item.file.name} again`} onClick={onRetry} /> : null}
      <IconButton icon={X} label={item.error ? `Remove ${item.file.name}` : `Cancel uploading ${item.file.name}`} onClick={onRemove} />
    </li>
  )
}

function UploadThumb({ file }: { file: File }) {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!file.type.startsWith('image/')) return
    const next = URL.createObjectURL(file)
    setUrl(next)
    return () => URL.revokeObjectURL(next)
  }, [file])
  return <span className="size-14 shrink-0 overflow-hidden rounded-slab bg-line">{url ? <img src={url} alt="" className="size-full object-cover opacity-60" /> : null}</span>
}
