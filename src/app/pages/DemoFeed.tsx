import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { useEffect, useRef } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router'
import type { DemoFeedItem } from '@shared/contract'
import { PLATFORMS } from '@shared/platforms'
import { linkStyle } from '@/components/activity/links'
import { PageHeader, Panel } from '@/components/page'
import { ChannelLabel } from '@/components/platform'
import { Button } from '@/components/ui/button'
import { EmptyState, ErrorNotice, Skeleton } from '@/components/ui/feedback'
import { Select } from '@/components/ui/field'
import { api, keys } from '@/lib/api'
import { formatDayTime } from '@/lib/format'

export default function DemoFeed() {
  const [params, setParams] = useSearchParams()
  const channelId = params.get('channel') ?? undefined
  const marked = decodeURIComponent(useLocation().hash.slice(1))

  const feed = useQuery({
    queryKey: [...keys.demoFeed(), channelId ?? 'all'],
    queryFn: () => api.demoFeed(channelId),
    refetchInterval: 15_000,
  })
  const channels = useQuery({ queryKey: keys.channels(), queryFn: api.channels })
  const demoChannels = channels.data?.filter((channel) => channel.isDemo) ?? []
  // Choosing an account also drops the mark, which belonged to the post that was linked to.
  const showChannel = (id: string) => setParams(id ? { channel: id } : {}, { replace: true })
  const missing = marked !== '' && feed.isSuccess && !feed.data.some((item) => item.id === marked)

  return (
    <>
      <PageHeader title="Demo feed">
        <Select aria-label="Account" value={channelId ?? ''} onChange={(event) => showChannel(event.target.value)} className="sm:max-w-72">
          <option value="">All demo accounts</option>
          {demoChannels.map((channel) => (
            <option key={channel.id} value={channel.id}>
              {PLATFORMS[channel.platform].name}: {channel.handle}
            </option>
          ))}
        </Select>
      </PageHeader>
      <Panel className="lg:grid lg:grid-cols-[minmax(0,40rem)_minmax(0,24rem)] lg:gap-x-12 xl:gap-x-20">
        <Rehearsal />
        <div className="lg:col-start-1 lg:row-start-1">
          {feed.isPending ? <LoadingFeed /> : null}
          {feed.error ? <ErrorNotice error={feed.error} onRetry={() => feed.refetch()} /> : null}
          {missing ? <p className="border-b border-line bg-sunken px-4 py-2 sm:px-6">The post you followed a link to is not in this list.</p> : null}
          {feed.data?.length === 0 ? <NothingYet onShowAll={channelId ? () => showChannel('') : undefined} /> : null}
          <ol aria-label="Posts from demo accounts, newest first">
            {feed.data?.map((item) => (
              <FeedPost key={item.id} item={item} marked={item.id === marked} />
            ))}
          </ol>
        </div>
      </Panel>
    </>
  )
}

function Rehearsal() {
  return (
    <aside aria-label="About the demo feed" className="flex flex-col gap-3 border-b border-line px-4 py-5 sm:px-6 lg:sticky lg:top-13 lg:col-start-2 lg:row-start-1 lg:self-start lg:border-b-0 lg:pl-0">
      <h2 className="text-lg font-semibold">A rehearsal, not the internet</h2>
      <p>Demo accounts post here and nowhere else. Nobody outside Runsheet can see any of this.</p>
      <p>To practise for the day something goes wrong, put one of these in the text of a post to a demo account:</p>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2">
        <dt className="font-semibold">#fail</dt>
        <dd>The post is refused, as when a platform turns the text down.</dd>
        <dt className="font-semibold">#timeout</dt>
        <dd>The connection drops while it is being sent, so you have to say whether it is there.</dd>
      </dl>
      <p>
        Either one then waits for you in{' '}
        <Link to="/activity?view=attention" className={linkStyle}>
          Activity
        </Link>
        .
      </p>
    </aside>
  )
}

function FeedPost({ item, marked }: { item: DemoFeedItem; marked: boolean }) {
  const ref = useRef<HTMLLIElement>(null)
  useEffect(() => {
    if (!marked) return
    ref.current?.scrollIntoView({ block: 'center' })
    ref.current?.focus({ preventScroll: true })
  }, [marked])
  return (
    <li
      ref={ref}
      id={item.id}
      tabIndex={-1}
      aria-current={marked || undefined}
      className={clsx('flex flex-col gap-3 border-b border-line px-4 py-4 outline-none last:border-b-0 sm:px-6', marked && 'bg-sunken')}
    >
      <div className="flex items-center justify-between gap-4">
        <ChannelLabel channel={item.channel} size={32} />
        <time dateTime={new Date(item.at).toISOString()} className="shrink-0 text-sm text-muted">
          {formatDayTime(item.at)}
        </time>
      </div>
      {marked ? <p className="font-semibold">This is the post you came to see.</p> : null}
      {item.body ? <p className="break-words whitespace-pre-wrap">{item.body}</p> : null}
      {item.mediaUrls.length > 0 ? <FeedMedia urls={item.mediaUrls} /> : null}
    </li>
  )
}

/** Every box has its height before the file arrives, so scrolling to a post lands on it. */
function FeedMedia({ urls }: { urls: string[] }) {
  return (
    <div className={clsx('grid gap-1', urls.length > 1 && 'grid-cols-2')}>
      {urls.map((url, index) => {
        const name = urls.length > 1 ? ` ${index + 1} of ${urls.length}` : ''
        return /\.(mp4|mov)$/i.test(url) ? (
          <video key={url} src={url} controls preload="metadata" playsInline aria-label={`Video${name}`} className={clsx('bg-ink object-contain', urls.length > 1 ? 'aspect-square size-full' : 'h-54 w-full sm:h-72')} />
        ) : (
          <img key={url} src={url} alt={`Image${name}`} loading="lazy" className={urls.length > 1 ? 'aspect-square size-full object-cover' : 'h-54 w-full object-contain object-left-top sm:h-72'} />
        )
      })}
    </div>
  )
}

function NothingYet({ onShowAll }: { onShowAll?: () => void }) {
  return (
    <EmptyState
      title={onShowAll ? 'This account has not posted anything' : 'No demo posts yet'}
      action={
        onShowAll ? (
          <Button onClick={onShowAll}>Show all demo accounts</Button>
        ) : (
          <Button variant="primary" asChild>
            <Link to="/compose">Write a post</Link>
          </Button>
        )
      }
    >
      Publish a post to a demo account and it shows up here.
    </EmptyState>
  )
}

function LoadingFeed() {
  return (
    <div role="status" aria-label="Loading the demo feed" className="flex flex-col gap-8 px-4 py-5 sm:px-6">
      {Array.from({ length: 4 }, (_, index) => (
        <div key={index} className="flex flex-col gap-3">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-14" />
        </div>
      ))}
    </div>
  )
}
