import { format } from 'date-fns'
import { Link } from 'react-router'
import type { ActivityEvent, ActivityItem } from '@shared/contract'
import { ErrorNotice } from '@/components/ui/feedback'
import { CheckUnknown } from './CheckUnknown'
import { useTargetAction } from './data'
import { FailedHelp } from './FailedHelp'
import { inSentence, isDemoLink, LiveLink, linkStyle, platformName } from './links'

export function RowDetails({ item, now }: { item: ActivityItem; now: number }) {
  const { target, channel, post } = item
  const action = useTargetAction(target.id)
  return (
    <div className="grid gap-x-12 gap-y-6 bg-sunken px-4 py-5 sm:px-6 md:pl-13 lg:grid-cols-[minmax(0,40rem)_minmax(0,1fr)]">
      <div className="flex min-w-0 flex-col items-start gap-5">
        {target.status === 'failed' ? <FailedHelp item={item} action={action} /> : null}
        {target.status === 'unknown' ? <CheckUnknown item={item} action={action} /> : null}
        {target.status !== 'failed' && target.status !== 'unknown' ? <Progress item={item} now={now} /> : null}
        {action.error ? <ErrorNotice error={action.error} className="w-full" /> : null}
        <section aria-label="The post" className="flex w-full gap-3">
          {post.thumbnailUrl ? <img src={post.thumbnailUrl} alt="" loading="lazy" className="size-18 shrink-0 rounded-slab bg-line object-cover" /> : null}
          <div className="flex min-w-0 flex-col items-start gap-1">
            <p className="max-w-prose break-words whitespace-pre-wrap">{post.text || 'No text'}</p>
            <p className="text-sm text-muted">
              {channel.displayName} on {platformName(channel)}
              {channel.isDemo ? ', a demo account' : ''}
              {post.mediaCount > 0 ? `, with ${post.mediaCount} ${post.mediaCount === 1 ? 'file' : 'files'}` : ''}.{' '}
              <Link to={`/compose/${post.id}`} className={linkStyle}>
                Open the post
              </Link>
            </p>
          </div>
        </section>
      </div>
      <Timeline events={item.events} errorMessage={target.errorMessage} />
    </div>
  )
}

function Progress({ item: { target, channel }, now }: { item: ActivityItem; now: number }) {
  const platform = platformName(channel)
  const next = target.nextRunAt && target.nextRunAt > now ? target.nextRunAt : null

  if (target.status === 'published') {
    return (
      <p>
        {target.publishedAt ? `Published ${inSentence(target.publishedAt)}. ` : 'Published. '}
        {target.externalUrl ? (
          <LiveLink href={target.externalUrl} className={`${linkStyle} inline-flex items-center gap-1`}>
            {isDemoLink(target.externalUrl) ? 'See it in the demo feed' : `View it on ${platform}`}
          </LiveLink>
        ) : (
          <span className="text-muted">No link was saved for it.</span>
        )}
      </p>
    )
  }
  if (target.status === 'scheduled') return <p>{next ? `Goes out ${inSentence(next)}.` : 'Due now. It goes out within a minute.'}</p>
  if (target.status === 'publishing') return <p>{platform} is receiving it right now.</p>
  if (target.status === 'waiting') {
    return <p>{`${platform} is processing the media. ${next ? `The next check is ${inSentence(next)}.` : 'The next check is any moment now.'}`}</p>
  }
  if (target.attempts === 0) return <p>In line to be sent. This usually takes a few seconds.</p>
  return (
    <div>
      <p>{`The last try did not get through. ${next ? `The next one is ${inSentence(next)}` : 'The next one is any moment now'}, by itself.`}</p>
      {target.errorMessage ? <p className="mt-1 text-muted">{target.errorMessage}</p> : null}
    </div>
  )
}

/** Stands in for an error that the row already shows in full beside the timeline. */
const shortly: Partial<Record<ActivityEvent['kind'], string>> = { failed: 'Did not go out.', unknown: 'The connection dropped.', retrying: 'Did not get through.' }

function Timeline({ events, errorMessage }: { events: ActivityEvent[]; errorMessage: string | null }) {
  if (events.length === 0) return null
  return (
    <section aria-label="What happened">
      <h3 className="mb-1.5 text-sm font-semibold">What happened</h3>
      <ol className="flex flex-col gap-1.5">
        {events.map((event) => (
          <li key={event.id} className="grid grid-cols-[9.5rem_minmax(0,1fr)] gap-3">
            <time dateTime={new Date(event.at).toISOString()} className="type-narrow whitespace-nowrap text-muted">
              {format(event.at, 'EEE d MMM, h:mm:ss aaa')}
            </time>
            <span className="break-words">{event.message === errorMessage ? (shortly[event.kind] ?? event.message) : event.message}</span>
          </li>
        ))}
      </ol>
    </section>
  )
}
