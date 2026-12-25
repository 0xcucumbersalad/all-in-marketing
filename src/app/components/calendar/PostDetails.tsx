import clsx from 'clsx'
import { CalendarClock, CalendarOff, Copy, ExternalLink, Pencil, Send, Trash2 } from 'lucide-react'
import { type FormEvent, useState } from 'react'
import { Link } from 'react-router'
import type { Channel, Post, PostTarget } from '@shared/contract'
import { PLATFORMS } from '@shared/platforms'
import { problemLink } from '@/components/activity/links'
import { startingTime } from '@/components/composer/times'
import { MediaThumb } from '@/components/MediaThumb'
import { PlatformMark } from '@/components/platform'
import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/field'
import { Tag } from '@/components/ui/feedback'
import { messageOf } from '@/lib/api'
import { formatDayTime, fromLocalInput, toLocalInput } from '@/lib/format'
import { isEditable, targetLabel, targetTone } from '@/lib/status'
import { whyRefused } from './dates'
import { type ChannelMap, stateOf, toneOf } from './posts'
import type { PostActions } from './usePostActions'

export const detailsTitle = (post: Post) => (post.scheduledAt === null ? 'Draft' : formatDayTime(post.scheduledAt))

export function PostDetails({ post, channels, now, actions, onDone }: { post: Post; channels: ChannelMap; now: number; actions: PostActions; onDone: () => void }) {
  return (
    <div className="flex flex-col gap-4">
      {post.status === 'draft' ? null : (
        <Tag tone={toneOf(post)} className="self-start">
          {stateOf(post)}
        </Tag>
      )}
      <p className={clsx('break-words whitespace-pre-wrap', !post.body.trim() && 'text-muted')}>{post.body.trim() || 'No text yet.'}</p>
      {post.media.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5">
          {post.media.map((media) => (
            <li key={media.id} className="size-18 overflow-hidden rounded-slab">
              <MediaThumb media={media} />
            </li>
          ))}
        </ul>
      ) : null}
      {post.targets.length > 0 ? (
        <ul className="border-t border-line">
          {post.targets.map((target) => (
            <TargetRow key={target.id} target={target} channel={channels.get(target.channelId)} />
          ))}
        </ul>
      ) : (
        <p className="border-t border-line pt-3 text-muted">No accounts picked. Edit the draft to choose where it goes.</p>
      )}
      {isEditable(post.status) ? <MoveForm key={post.scheduledAt} post={post} now={now} actions={actions} onDone={onDone} /> : null}
    </div>
  )
}

function TargetRow({ target, channel }: { target: PostTarget; channel: Channel | undefined }) {
  const problem = target.status === 'failed' || target.status === 'unknown'
  return (
    <li className="flex flex-col gap-1 border-b border-line py-1.75">
      <div className="flex items-center gap-2">
        {channel ? <PlatformMark platform={channel.platform} size={15} /> : null}
        <span className={clsx('min-w-0 flex-1 truncate', channel ? 'font-semibold' : 'text-muted')}>{channel?.handle ?? 'Account no longer connected'}</span>
        {target.externalUrl ? <PlatformLink url={target.externalUrl} name={channel ? PLATFORMS[channel.platform].name : 'the platform'} /> : null}
        {target.status === 'draft' || target.status === 'scheduled' ? null : <Tag tone={targetTone[target.status]}>{targetLabel[target.status]}</Tag>}
      </div>
      {target.bodyOverride !== null ? (
        <p className="text-sm break-words whitespace-pre-wrap text-muted">
          <span className="font-semibold">Its own text:</span> {target.bodyOverride}
        </p>
      ) : null}
      {target.errorMessage ? <p className={clsx('text-sm', target.status === 'unknown' ? 'text-plum' : 'text-brick-deep')}>{target.errorMessage}</p> : null}
      {problem ? (
        <Link to={problemLink(target.id)} className="self-start text-sm font-semibold underline underline-offset-2">
          {target.status === 'failed' ? 'Fix it in Activity' : 'Settle it in Activity'}
        </Link>
      ) : null}
    </li>
  )
}

/** Demo accounts link to a page of ours, real ones to the platform. */
function PlatformLink({ url, name }: { url: string; name: string }) {
  const className = 'inline-flex shrink-0 items-center gap-1 text-sm font-semibold underline underline-offset-2'
  if (url.startsWith('/')) {
    return (
      <Link to={url} className={className}>
        View post
      </Link>
    )
  }
  return (
    <a href={url} target="_blank" rel="noreferrer" className={className} aria-label={`View on ${name}, opens a new tab`}>
      View post <ExternalLink size={12} aria-hidden />
    </a>
  )
}

/** Moving without dragging. Works to the minute, and for any date. */
function MoveForm({ post, now, actions, onDone }: { post: Post; now: number; actions: PostActions; onDone: () => void }) {
  const draft = post.status === 'draft'
  const [value, setValue] = useState(() => toLocalInput(post.scheduledAt ?? startingTime(new Date(now))))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const at = fromLocalInput(value, post.scheduledAt)
    if (Number.isNaN(at)) return setError('Pick a date and a time.')
    const refused = whyRefused(at, Date.now())
    if (refused) return setError(`${refused}. Pick a later time.`)
    setBusy(true)
    try {
      await actions.schedule(post, at)
      onDone()
    } catch (reason) {
      setError(messageOf(reason))
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} noValidate className="flex items-end gap-2">
      <Field label="Goes out at" error={error} className="min-w-0 flex-1">
        <Input
          type="datetime-local"
          value={value}
          min={toLocalInput(now)}
          onChange={(event) => {
            setValue(event.target.value)
            setError(null)
          }}
        />
      </Field>
      <Button type="submit" busy={busy} icon={CalendarClock} disabled={!draft && fromLocalInput(value, post.scheduledAt) === post.scheduledAt} className={error ? 'self-start mt-5.5' : undefined}>
        {draft ? 'Schedule post' : 'Change time'}
      </Button>
    </form>
  )
}

/** What can be done, by state. `ask` puts the details away while a question is on screen. */
export function PostButtons({ post, actions, onDone, ask }: { post: Post; actions: PostActions; onDone: () => void; ask: (question: () => Promise<boolean>) => void }) {
  const editable = isEditable(post.status)
  const run = (work: () => Promise<void>) => {
    onDone()
    void work()
  }
  return (
    <div className="flex flex-1 flex-wrap gap-2">
      {editable ? (
        <>
          <Button asChild variant="primary" size="sm">
            <Link to={`/compose/${post.id}`}>
              <Pencil size={14} aria-hidden />
              {post.status === 'draft' ? 'Edit draft' : 'Edit post'}
            </Link>
          </Button>
          <Button size="sm" icon={Send} disabled={post.targets.length === 0} onClick={() => ask(() => actions.publish(post))}>
            Publish now
          </Button>
        </>
      ) : null}
      {post.status === 'scheduled' ? (
        <Button size="sm" icon={CalendarOff} onClick={() => run(() => actions.unschedule(post))}>
          Take off the schedule
        </Button>
      ) : null}
      <Button size="sm" icon={Copy} onClick={() => run(() => actions.duplicate(post))}>
        Duplicate
      </Button>
      {editable ? (
        <Button size="sm" icon={Trash2} className="text-brick!" onClick={() => ask(() => actions.remove(post))}>
          Delete
        </Button>
      ) : null}
    </div>
  )
}
