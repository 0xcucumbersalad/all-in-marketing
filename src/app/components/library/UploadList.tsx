import clsx from 'clsx'
import { CircleAlert, Info, RotateCw, X } from 'lucide-react'
import { Button, IconButton } from '@/components/ui/button'
import { Spinner } from '@/components/ui/feedback'
import type { UploadItem, useUploads } from '@/lib/uploads'
import { countOf } from './describe'

interface UploadListProps extends Pick<ReturnType<typeof useUploads>, 'uploads' | 'cancel' | 'retry' | 'dismiss'> {
  /** The place each upload will take in the post, by key. */
  numbers?: Map<string, number>
}

/** Files on their way in, and those that need a word. Finished ones leave the list and show up as pictures. */
export function UploadList({ uploads, cancel, retry, dismiss, numbers }: UploadListProps) {
  const active = uploads.filter((item) => item.state === 'waiting' || item.state === 'working').length
  const failed = uploads.filter((item) => item.state === 'failed').length
  const settled = uploads.filter((item) => item.state === 'failed' || item.state === 'done')
  const summary = [active > 0 && `${countOf(active, 'file')} uploading.`, failed > 0 && `${countOf(failed, 'file')} could not be added.`].filter(Boolean).join(' ')
  return (
    <>
      <p role="status" className="sr-only">
        {summary}
      </p>
      {uploads.length > 0 ? (
        <div className="mb-4 border-y border-line">
          <ul aria-label="Uploads" className="max-h-64 divide-y divide-line overflow-y-auto">
            {uploads.map((item) => (
              <Row key={item.key} item={item} number={numbers?.get(item.key)} onCancel={() => cancel(item.key)} onRetry={() => retry(item.key)} onDismiss={() => dismiss(item.key)} />
            ))}
          </ul>
          {settled.length > 1 ? (
            <Button variant="ghost" size="sm" className="my-1 -ml-2.5" onClick={() => settled.forEach((item) => dismiss(item.key))}>
              Dismiss all messages
            </Button>
          ) : null}
        </div>
      ) : null}
    </>
  )
}

interface RowProps {
  item: UploadItem
  number?: number
  onCancel: () => void
  onRetry: () => void
  onDismiss: () => void
}

function Row({ item, number, onCancel, onRetry, onDismiss }: RowProps) {
  const active = item.state === 'waiting' || item.state === 'working'
  return (
    <li className="flex items-center gap-x-3 py-1.5">
      <span className="flex w-4 shrink-0 justify-center text-muted">
        {item.state === 'failed' ? <CircleAlert size={16} aria-hidden className="text-brick" /> : item.state === 'done' ? <Info size={16} aria-hidden /> : item.state === 'working' ? <Spinner /> : null}
      </span>
      <div className="min-w-0 flex-1 items-baseline gap-x-4 sm:grid sm:grid-cols-[13rem_minmax(0,1fr)]">
        <p className="truncate font-semibold" title={item.name}>
          {item.name}
        </p>
        <div className="flex items-baseline gap-3 text-sm text-muted">
          {number !== undefined && active ? <span className="shrink-0">Will be number {number}</span> : null}
          {item.message ? <p className={clsx(item.state === 'failed' && 'text-brick-deep')}>{item.message}</p> : <Progress item={item} />}
        </div>
      </div>
      {item.canRetry && item.state === 'failed' ? (
        <Button size="sm" icon={RotateCw} onClick={onRetry}>
          Try again
        </Button>
      ) : null}
      <IconButton size="sm" icon={X} label={active ? `Cancel ${item.name}` : `Dismiss the message about ${item.name}`} onClick={active ? onCancel : onDismiss} />
    </li>
  )
}

function Progress({ item }: { item: UploadItem }) {
  if (item.state === 'waiting') return <p>Waiting for the others</p>
  if (item.progress === null) return <p>Preparing</p>
  const percent = Math.round(item.progress * 100)
  return (
    <div className="flex flex-1 items-center gap-3">
      <div role="progressbar" aria-label={`Uploading ${item.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="h-1.5 flex-1 bg-line">
        <div className="h-full bg-marigold transition-[width]" style={{ width: `${percent}%` }} />
      </div>
      <span className="w-14 text-right">{percent === 100 ? 'Finishing' : `${percent}%`}</span>
    </div>
  )
}
