import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { useEffect, useState } from 'react'
import type { Media, MediaKind } from '@shared/contract'
import { api, keys } from '@/lib/api'
import { useUploads } from '@/lib/uploads'
import { AddFilesButton, FileDropArea } from './library/add-files'
import { ContactSheet, ContactSheetSkeleton, sheetShape, type TileProps } from './library/ContactSheet'
import { countOf, formatDuration, kindName } from './library/describe'
import { UploadList } from './library/UploadList'
import { MediaThumb } from './MediaThumb'
import { Button, Segmented } from './ui/button'
import { ErrorNotice } from './ui/feedback'
import { Dialog } from './ui/overlay'

export interface MediaPickerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Already in the post, in order. Shown as picked. */
  selected: Media[]
  /** The full new selection, in order. */
  onPick: (media: Media[]) => void
  max?: number
}

/** Dialog to pick from the library or upload new files. */
export function MediaPicker(props: MediaPickerProps) {
  // Mounted per opening, so each one starts from what is in the post now.
  return props.open ? <OpenPicker {...props} /> : null
}

function OpenPicker({ onOpenChange, selected, onPick, max = 20 }: MediaPickerProps) {
  const library = useQuery({ queryKey: keys.media(), queryFn: api.media })
  const { uploads, add, cancel, retry, dismiss } = useUploads()
  const [kind, setKind] = useState<MediaKind | null>(null)
  const [note, setNote] = useState<string | null>(null)
  // The dialog closes without giving the focus back to what opened it.
  const [opener] = useState(() => document.activeElement)
  useEffect(() => () => void setTimeout(() => opener instanceof HTMLElement && opener.focus()), [opener])
  /** Media ids, and keys of files still uploading, which hold their place until they are done. */
  const [picked, setPicked] = useState(() => selected.map((item) => item.id))

  const stored = library.data ?? []
  // What the post already has shows even before the library has loaded.
  const all = [...stored, ...selected.filter((item) => !stored.some((other) => other.id === item.id))]
  const shown = all.filter((item) => kind === null || item.kind === kind)
  const mixed = all.some((item) => item.kind === 'image') && all.some((item) => item.kind === 'video')
  const numbers = new Map(picked.map((key, index) => [key, index + 1]))
  const pending = uploads.filter((item) => numbers.has(item.key)).length
  const unchanged = picked.length === selected.length && picked.every((id, index) => id === selected[index]!.id)

  const toggle = (id: string) => {
    setNote(null)
    if (numbers.has(id)) setPicked(picked.filter((other) => other !== id))
    else if (picked.length < max) setPicked([...picked, id])
    else if (max === 1) setPicked([id])
    else setNote(`${max} is the most you can pick. Take one out to add another.`)
  }

  const addFiles = (files: File[]) => {
    const keys = add(files, (key, media) =>
      setPicked((now) => {
        if (!media) return now.filter((other) => other !== key)
        if (now.includes(key)) return now.map((other) => (other === key ? media.id : other))
        return now.length < max ? [...now, media.id] : now
      }),
    )
    const room = max - picked.length
    setPicked([...picked, ...keys.slice(0, room)])
    setNote(keys.length > room ? `Only ${max} can be picked, so ${room === 0 ? 'the new files' : `${keys.length - room} of the new files`} will go to the library without being picked.` : null)
  }

  const finish = () => {
    onPick(picked.flatMap((id) => all.find((item) => item.id === id) ?? []))
    onOpenChange(false)
  }

  const footer = (
    <>
      <p role="status" className="mr-auto self-center text-muted">
        {picked.length} of {max} picked
      </p>
      <Button onClick={() => onOpenChange(false)}>Cancel</Button>
      <Button variant="primary" busy={pending > 0} disabled={unchanged} onClick={finish}>
        {pending > 0 ? `Uploading ${countOf(pending, 'file')}` : picked.length === 0 && !unchanged ? 'Take all out of the post' : 'Use in post'}
      </Button>
    </>
  )

  return (
    <Dialog open onOpenChange={onOpenChange} title="Add images and videos" size="lg" footer={footer}>
      <FileDropArea onFiles={addFiles} label="Drop to upload and pick" />
      <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2">
        <AddFilesButton onFiles={addFiles} />
        <p className="mr-auto text-sm text-muted pointer-coarse:hidden">You can also drop or paste files here.</p>
        {mixed ? (
          <Segmented
            label="Kind of file"
            value={kind ?? 'all'}
            onChange={(value) => setKind(value === 'all' ? null : value)}
            options={[
              { value: 'all', label: 'All' },
              { value: 'image', label: 'Images' },
              { value: 'video', label: 'Videos' },
            ]}
          />
        ) : null}
      </div>
      <UploadList uploads={uploads} cancel={cancel} retry={retry} dismiss={dismiss} numbers={numbers} />
      {note ? (
        <p role="alert" className="mb-4 bg-sunken px-3 py-2">
          {note}
        </p>
      ) : null}
      {library.error ? <ErrorNotice error={library.error} onRetry={() => library.refetch()} className="mb-4" /> : null}
      {library.isPending ? <ContactSheetSkeleton size="small" /> : null}
      {library.data && all.length === 0 && uploads.length === 0 ? <p className="py-6 text-muted">The library is empty. Files you add here are kept there for later posts.</p> : null}
      <ContactSheet items={shown} size="small" role="listbox" aria-multiselectable aria-label="Library, newest first">
        {(item, tile) => <Option item={item} tile={tile} number={numbers.get(item.id)} full={picked.length >= max && max > 1} onToggle={() => toggle(item.id)} />}
      </ContactSheet>
    </Dialog>
  )
}

function Option({ item, tile, number, full, onToggle }: { item: Media; tile: TileProps; number?: number; full: boolean; onToggle: () => void }) {
  const isPicked = number !== undefined
  const name = item.alt || item.filename
  const length = item.durationMs ? `, ${formatDuration(item.durationMs)}` : ''
  return (
    <button
      type="button"
      {...tile}
      role="option"
      aria-selected={isPicked}
      aria-label={`${kindName[item.kind]}: ${name}${length}${isPicked ? `. Number ${number} in the post` : ''}`}
      title={item.filename}
      onClick={onToggle}
      className="group relative block w-full"
      style={{ aspectRatio: sheetShape(item) }}
    >
      <MediaThumb media={item} fit="contain" className={clsx(full && !isPicked && 'opacity-45')} />
      <span aria-hidden className={clsx('absolute inset-0', isPicked ? 'border-3 border-pine' : 'border border-ink/15 group-hover:border-2 group-hover:border-ink')} />
      {isPicked || !full ? (
        <span
          aria-hidden
          className={clsx(
            'absolute top-1.5 left-1.5 flex size-6 items-center justify-center rounded-slab font-semibold',
            isPicked ? 'bg-pine text-white' : 'border border-line-strong bg-surface/90',
          )}
        >
          {number}
        </span>
      ) : null}
      {item.durationMs ? <span className="type-narrow absolute right-1 bottom-1 rounded-slab bg-ink/80 px-1 text-xs text-white">{formatDuration(item.durationMs)}</span> : null}
    </button>
  )
}
