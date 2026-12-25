import clsx from 'clsx'
import { ChevronRight } from 'lucide-react'
import { useState } from 'react'
import type { ActivityItem } from '@shared/contract'
import { PlatformMark } from '@/components/platform'
import { Tag } from '@/components/ui/feedback'
import { formatDay, formatTime } from '@/lib/format'
import { targetLabel, targetTone } from '@/lib/status'
import { rowId } from './data'
import { inSentence, isDemoLink, LiveLink, platformName } from './links'
import { RowDetails } from './RowDetails'

/** What a row that is not finished is waiting for. */
function nextStep({ target }: ActivityItem, now: number): string | null {
  const at = target.nextRunAt
  if (!at) return null
  if (target.status === 'scheduled') return at > now ? `Goes out ${inSentence(at)}` : 'Due now'
  if (at <= now) return null
  if (target.status === 'queued') return `Next try ${formatTime(at)}`
  if (target.status === 'waiting') return `Next check ${formatTime(at)}`
  return null
}

export function LogRow({
  item,
  now,
  open,
  onToggle,
  urgent = false,
  showDay = false,
}: {
  item: ActivityItem
  now: number
  open: boolean
  onToggle: () => void
  /** Needs a person, so the error is on the row itself. */
  urgent?: boolean
  /** For rows that are not listed under their day. */
  showDay?: boolean
}) {
  const { target, channel, post } = item
  // Kept in the page once opened, so closing a row does not lose text being corrected in it.
  const [opened, setOpened] = useState(open)
  if (open && !opened) setOpened(true)

  const step = nextStep(item, now)
  const detailsId = `${rowId(target.id)}-details`
  return (
    <li className="border-b border-line last:border-b-0">
      <div className="flex items-stretch hover:bg-sunken/60">
        <button
          type="button"
          id={rowId(target.id)}
          aria-expanded={open}
          aria-controls={opened ? detailsId : undefined}
          onClick={onToggle}
          className="grid min-w-0 flex-1 grid-cols-[1rem_auto_minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-1 py-2 pl-4 text-left focus-visible:-outline-offset-2 max-md:pr-4 sm:pl-6 md:pr-2 md:grid-cols-[1rem_6rem_12.5rem_minmax(0,1fr)_4.75rem] md:gap-x-3 pointer-coarse:py-3"
        >
          <ChevronRight size={16} aria-hidden className={clsx('text-muted transition-transform', open && 'rotate-90')} />
          <span className="flex">
            <Tag tone={targetTone[target.status]}>{targetLabel[target.status]}</Tag>
          </span>
          <span className="flex min-w-0 items-center gap-1.5">
            <PlatformMark platform={channel.platform} />
            <span className="type-narrow truncate font-semibold">{channel.handle}</span>
          </span>
          <span className="col-span-3 col-start-2 flex min-w-0 flex-col max-md:row-start-2 md:col-span-1 md:col-start-auto">
            <span className="flex min-w-0 gap-4 max-md:flex-col max-md:gap-0.5">
              <span className={clsx('min-w-0 flex-1', urgent ? 'line-clamp-2 break-words md:line-clamp-1 md:break-all' : 'line-clamp-1 break-all')}>{post.text || 'No text'}</span>
              {step ? <span className="shrink-0 text-muted">{step}</span> : null}
            </span>
            {urgent && !open && target.errorMessage ? (
              <span className={clsx('line-clamp-2 md:line-clamp-1', target.status === 'unknown' ? 'text-plum' : 'text-brick')}>{target.errorMessage}</span>
            ) : null}
          </span>
          <time dateTime={new Date(item.updatedAt).toISOString()} className="type-narrow flex justify-end gap-x-1 text-right whitespace-nowrap text-muted max-md:col-start-4 max-md:row-start-1 md:flex-col">
            {showDay ? <span>{formatDay(item.updatedAt)}</span> : null}
            <span>{formatTime(item.updatedAt)}</span>
          </time>
        </button>
        <span className="hidden w-30 shrink-0 items-center pr-6 pl-2 md:flex">
          {target.externalUrl ? (
            <LiveLink
              href={target.externalUrl}
              label={`${isDemoLink(target.externalUrl) ? 'See in the demo feed' : `View on ${platformName(channel)}`}: ${post.text.slice(0, 60)}`}
              className="inline-flex items-center gap-1 whitespace-nowrap font-semibold text-pine hover:underline"
            >
              {isDemoLink(target.externalUrl) ? 'Demo feed' : 'View post'}
            </LiveLink>
          ) : null}
        </span>
      </div>
      {opened ? (
        <div id={detailsId} hidden={!open}>
          <RowDetails item={item} now={now} />
        </div>
      ) : null}
    </li>
  )
}
