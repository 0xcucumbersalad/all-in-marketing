import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, Link2, PenLine, Trash2 } from 'lucide-react'
import { type FormEvent, type MouseEvent, type ReactNode, useEffect, useEffectEvent, useId, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { toast } from 'sonner'
import type { Media } from '@shared/contract'
import { Button, IconButton } from '@/components/ui/button'
import { ErrorNotice } from '@/components/ui/feedback'
import { Field, Textarea } from '@/components/ui/field'
import { Dialog, useConfirm } from '@/components/ui/overlay'
import { api, keys, messageOf } from '@/lib/api'
import { formatBytes, formatDayTime } from '@/lib/format'
import { focusTile } from './ContactSheet'
import { countOf, formatDuration, kindName, shapeName } from './describe'

interface MediaDetailProps {
  media: Media
  /** Counting from 1, in the list being looked through. */
  place: number
  total: number
  onStep: (by: 1 | -1) => void
  onClose: () => void
}

/** One file, large, with everything you can do to it. */
export function MediaDetail({ media, place, total, onStep, onClose }: MediaDetailProps) {
  const queryClient = useQueryClient()
  const ask = useConfirm()
  const navigate = useNavigate()
  const noteId = useId()
  /** What has been typed and not saved. Null when nothing has. */
  const [draft, setDraft] = useState<string | null>(null)
  const alt = (draft ?? media.alt).trim()
  const changed = alt !== media.alt
  const kind = kindName[media.kind].toLowerCase()

  const save = useMutation({
    mutationFn: () => api.updateMedia(media.id, { alt }),
    onSuccess: (saved) => {
      setDraft(null)
      queryClient.setQueryData<Media[]>(keys.media(), (old) => old?.map((item) => (item.id === saved.id ? saved : item)))
      void queryClient.invalidateQueries({ queryKey: keys.posts() })
      toast.success('Alt text saved')
    },
  })
  const remove = useMutation({
    mutationFn: () => api.deleteMedia(media.id),
    onSuccess: () => {
      onClose()
      queryClient.setQueryData<Media[]>(keys.media(), (old) => old?.filter((item) => item.id !== media.id))
      toast.success(`${kindName[media.kind]} deleted`)
    },
    // The count was out of date, or it is already gone.
    onError: () => queryClient.invalidateQueries({ queryKey: keys.media() }),
  })

  // The dialog closes without giving the focus back, so the keyboard would start over at the top of the page.
  const returnFocus = useEffectEvent(() => focusTile(media.id))
  useEffect(() => () => void setTimeout(returnFocus), [])
  const confirm = async (...request: Parameters<typeof ask>) => {
    const from = document.activeElement
    const answer = await ask(...request)
    if (from instanceof HTMLElement) setTimeout(() => from.focus())
    return answer
  }

  const leave = async (go: () => void) => {
    if (changed && !(await confirm({ title: 'Leave without saving the alt text?', body: 'What you typed will be lost.', action: 'Leave without saving', danger: true }))) return
    setDraft(null)
    save.reset()
    remove.reset()
    go()
  }
  const compose = `/compose?media=${media.id}`
  const onCompose = (event: MouseEvent) => {
    // In a new tab or window, this page and what was typed stay.
    if (!changed || event.metaKey || event.ctrlKey || event.shiftKey) return
    event.preventDefault()
    void leave(() => navigate(compose))
  }
  const askToDelete = async () => {
    if (await confirm({ title: `Delete this ${kind}?`, body: `${media.filename} will be gone for good, and its link will stop working.`, action: `Delete ${kind}`, danger: true })) remove.mutate()
  }
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(new URL(media.url, window.location.origin).href)
      toast.success('Link copied')
    } catch {
      toast.error('The browser did not allow copying. Open the file and copy its address instead.')
    }
  }

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : null
    if (!step || event.altKey || event.ctrlKey || event.metaKey || (event.target as Element).closest?.('textarea, video, [role=alertdialog]')) return
    if (place + step >= 1 && place + step <= total) void leave(() => onStep(step))
  })
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKey(event)
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [])

  const stepButton = (by: 1 | -1) => {
    const blocked = place + by < 1 || place + by > total
    // Not `disabled`: that would drop the keyboard focus on reaching the end.
    return { 'aria-disabled': blocked, onClick: () => blocked || void leave(() => onStep(by)), className: 'aria-disabled:cursor-not-allowed aria-disabled:text-line-strong' }
  }

  const footer = (
    <>
      <div className="mr-auto -ml-2 flex items-center gap-1">
        <IconButton icon={ChevronLeft} label="Previous" {...stepButton(-1)} />
        <IconButton icon={ChevronRight} label="Next" {...stepButton(1)} />
        <span className="ml-1 whitespace-nowrap text-muted">
          {place} of {total}
        </span>
      </div>
      <Button icon={Trash2} onClick={askToDelete} busy={remove.isPending} disabled={media.usedIn > 0} aria-describedby={media.usedIn > 0 ? noteId : undefined}>
        Delete
      </Button>
      <Button icon={Link2} onClick={copyLink}>
        Copy link
      </Button>
      <Button asChild variant="primary">
        <Link to={compose} onClick={onCompose}>
          <PenLine size={16} aria-hidden />
          Write a post with this
        </Link>
      </Button>
    </>
  )

  return (
    <Dialog open onOpenChange={(open) => !open && leave(onClose)} title={`${kindName[media.kind]} details`} size="lg" footer={footer}>
      <div className="grid gap-5 sm:grid-cols-[minmax(0,1fr)_17rem]">
        <Preview media={media} />
        <div className="flex min-w-0 flex-col gap-5">
          <form
            className="flex flex-col items-start gap-2"
            onSubmit={(event: FormEvent) => {
              event.preventDefault()
              save.mutate()
            }}
          >
            <Field
              label="Alt text"
              hint={`Read aloud to people who cannot see the ${kind}. Say what it shows, including any words on it.`}
              className="w-full"
            >
              <Textarea rows={4} maxLength={1_500} value={draft ?? media.alt} onChange={(event) => setDraft(event.target.value)} />
            </Field>
            {save.error ? <ErrorNotice error={save.error} className="w-full" /> : null}
            <Button type="submit" size="sm" busy={save.isPending} disabled={!changed}>
              Save alt text
            </Button>
          </form>
          <Facts media={media} />
          {media.usedIn > 0 ? (
            <p id={noteId} className="text-sm text-muted">
              It cannot be deleted while a post uses it. Published posts keep their media.
            </p>
          ) : null}
          {remove.error ? <ErrorNotice error={new Error(messageOf(remove.error))} /> : null}
        </div>
      </div>
    </Dialog>
  )
}

function Preview({ media }: { media: Media }) {
  // The box keeps its height from file to file, so the buttons below stay put.
  const size = 'block max-h-[45dvh] max-w-full sm:max-h-full'
  return (
    <div className="flex items-center justify-center self-start bg-sunken sm:h-[min(64dvh,34rem)]">
      {media.kind === 'image' ? (
        <img src={media.url} alt={media.alt || 'No alt text yet'} width={media.width ?? undefined} height={media.height ?? undefined} className={`${size} h-auto w-auto object-contain outline -outline-offset-1 outline-ink/15`} />
      ) : (
        <video src={media.url} controls playsInline preload="metadata" aria-label={media.alt || media.filename} className={`${size} w-full`} />
      )}
    </div>
  )
}

function Facts({ media }: { media: Media }) {
  const { width, height, durationMs } = media
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
      <Fact name="File">
        <span className="wrap-anywhere">{media.filename}</span>
      </Fact>
      {width && height ? (
        <Fact name="Dimensions">
          {width} × {height} pixels
        </Fact>
      ) : null}
      {width && height ? <Fact name="Shape">{shapeName(width, height)}</Fact> : null}
      {media.kind === 'video' ? <Fact name="Length">{durationMs ? formatDuration(durationMs) : 'Not known'}</Fact> : null}
      <Fact name="Size">{formatBytes(media.bytes)}</Fact>
      <Fact name="Added">{formatDayTime(media.createdAt)}</Fact>
      <Fact name="Used in">{media.usedIn === 0 ? 'No posts yet' : countOf(media.usedIn, 'post')}</Fact>
    </dl>
  )
}

const Fact = ({ name, children }: { name: string; children: ReactNode }) => (
  <>
    <dt className="text-muted">{name}</dt>
    <dd>{children}</dd>
  </>
)
