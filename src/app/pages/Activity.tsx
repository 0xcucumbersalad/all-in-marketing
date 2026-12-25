import { useQuery, useQueryClient } from '@tanstack/react-query'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import type { ActivityItem } from '@shared/contract'
import { PLATFORMS } from '@shared/platforms'
import { rowId, useActivityLog, type View, VIEWS } from '@/components/activity/data'
import { LogRow } from '@/components/activity/LogRow'
import { PageHeader, Panel } from '@/components/page'
import { Button, Segmented } from '@/components/ui/button'
import { EmptyState, ErrorNotice, Skeleton } from '@/components/ui/feedback'
import { Select } from '@/components/ui/field'
import { api, keys } from '@/lib/api'
import { formatDay } from '@/lib/format'

const isView = (value: string | null): value is View => VIEWS.some((view) => view === value)

/** More than this at the top would bury the rest of the log. The others stay in their days. */
const MAX_LIFTED = 6

export default function Activity() {
  const [params, setParams] = useSearchParams()
  const requested = params.get('view')
  const view = isView(requested) ? requested : 'all'
  const channelId = params.get('channel') ?? undefined
  const setParam = (name: 'view' | 'channel', value: string | null) =>
    setParams(
      (current) => {
        if (value) current.set(name, value)
        else current.delete(name)
        current.delete('target')
        return current
      },
      { replace: true },
    )

  /** Followed from a post that failed: that row starts open. */
  const wanted = params.get('target')
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(wanted ? [wanted] : []))
  const toggle = (id: string) =>
    setOpen((current) => {
      const next = new Set(current)
      if (!next.delete(id)) next.add(id)
      return next
    })

  const log = useActivityLog(view, channelId)
  const attention = useActivityLog('attention', channelId)
  // On the full log, what needs a person is lifted out of its day and put first.
  const urgent = view === 'all' ? attention.items.slice(0, MAX_LIFTED) : []
  const lifted = new Set(urgent.map((item) => item.target.id))
  const days = Object.entries(Object.groupBy(log.items.filter((item) => !lifted.has(item.target.id)), (item) => formatDay(item.updatedAt)))
  const counts = attention.counts ?? log.counts
  const loading = log.isPending || (view === 'all' && attention.isPending)
  const now = log.dataUpdatedAt

  const wantedIsHere = !loading && log.items.some((item) => item.target.id === wanted)
  const brought = useRef(false)
  useEffect(() => {
    if (!wanted || !wantedIsHere || brought.current) return
    brought.current = true
    const element = document.getElementById(rowId(wanted))
    element?.focus({ preventScroll: true })
    element?.scrollIntoView({ block: 'center' })
  }, [wanted, wantedIsHere])

  // The menu counts on its own, every 30 seconds. Without this the two would disagree until then.
  const queryClient = useQueryClient()
  const attentionCount = counts?.attention
  useEffect(() => {
    if (attentionCount !== undefined) void queryClient.invalidateQueries({ queryKey: keys.activity({ counts: true }), exact: true })
  }, [queryClient, attentionCount])

  const row = (item: ActivityItem) => (
    <LogRow
      key={item.target.id}
      item={item}
      now={now}
      open={open.has(item.target.id)}
      onToggle={() => toggle(item.target.id)}
      urgent={view === 'attention' || lifted.has(item.target.id)}
      showDay={lifted.has(item.target.id)}
    />
  )

  return (
    <>
      <PageHeader title="Activity">
        <div className="max-w-full overflow-x-auto">
          <Segmented
            label="Show"
            value={view}
            onChange={(next) => setParam('view', next === 'all' ? null : next)}
            options={[
              { value: 'all', label: 'All' },
              { value: 'attention', label: <Counted label="Needs attention" count={counts?.attention} /> },
              { value: 'in_flight', label: <Counted label="In progress" count={counts?.inFlight} /> },
              { value: 'published', label: 'Published' },
            ]}
          />
        </div>
        <AccountFilter value={channelId} onChange={(id) => setParam('channel', id)} />
      </PageHeader>
      <Panel>
        <div id="activity-log" tabIndex={-1} className="outline-none">
          {loading ? <LoadingRows /> : null}
          {log.error && !log.isFetchNextPageError ? <ErrorNotice error={log.error} onRetry={() => log.refetch()} /> : null}
          {urgent.length > 0 ? (
            <Group title="Needs attention" className="text-brick-deep">
              {urgent.map(row)}
            </Group>
          ) : null}
          {urgent.length > 0 && attention.items.length > urgent.length ? (
            <div className="border-t border-line px-4 pt-3 sm:px-6">
              <Button size="sm" onClick={() => setParam('view', 'attention')}>
                Show all {counts?.attention} that need attention
              </Button>
            </div>
          ) : null}
          {loading
            ? null
            : days.map(([day, items]) => (
                <Group key={day} title={day}>
                  {items?.map(row)}
                </Group>
              ))}
          {log.isSuccess && log.items.length === 0 && urgent.length === 0 ? <Nothing view={view} onShowAll={channelId ? () => setParam('channel', null) : undefined} /> : null}
          {log.isFetchNextPageError ? <ErrorNotice error={log.error} onRetry={() => log.fetchNextPage()} /> : null}
          {log.hasNextPage && !log.isFetchNextPageError ? (
            <div className="border-t border-line px-4 py-3 sm:px-6">
              <Button busy={log.isFetchingNextPage} onClick={() => log.fetchNextPage()}>
                Load older entries
              </Button>
            </div>
          ) : null}
        </div>
      </Panel>
    </>
  )
}

function Counted({ label, count = 0 }: { label: string; count?: number }) {
  return count > 0 ? (
    <>
      {label} <span className="ml-0.5">{count}</span>
    </>
  ) : (
    label
  )
}

function Group({ title, className = '', children }: { title: string; className?: string; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <h2 className={`sticky top-13 z-10 border-b border-line bg-surface px-4 pt-4 pb-1.5 font-semibold sm:px-6 ${className}`}>{title}</h2>
      <ul>{children}</ul>
    </section>
  )
}

function AccountFilter({ value, onChange }: { value: string | undefined; onChange: (id: string | null) => void }) {
  const channels = useQuery({ queryKey: keys.channels(), queryFn: api.channels })
  const known = channels.data?.some((channel) => channel.id === value)
  return (
    <Select aria-label="Account" value={value ?? ''} onChange={(event) => onChange(event.target.value || null)} className="sm:max-w-72">
      <option value="">All accounts</option>
      {channels.data?.map((channel) => (
        <option key={channel.id} value={channel.id}>
          {PLATFORMS[channel.platform].name}: {channel.handle}
        </option>
      ))}
      {value && channels.data && !known ? <option value={value}>An account that was disconnected</option> : null}
    </Select>
  )
}

const nothing: Record<View, { title: string; text: string }> = {
  all: { title: 'Nothing has gone out yet', text: 'Once a post is scheduled, everything that happens to it is listed here, account by account.' },
  attention: { title: 'Nothing needs attention', text: 'Posts that fail, and posts you need to check on, show up here.' },
  in_flight: { title: 'Nothing is going out right now', text: 'Posts are listed here while they are being sent. Later ones are on the calendar.' },
  published: { title: 'Nothing is published yet', text: 'Posts are listed here with a link once they are live.' },
}

function Nothing({ view, onShowAll }: { view: View; onShowAll?: () => void }) {
  const { title, text } = nothing[view]
  if (onShowAll) {
    return (
      <EmptyState title={`${title} for this account`} action={<Button onClick={onShowAll}>Show all accounts</Button>}>
        {text}
      </EmptyState>
    )
  }
  return (
    <EmptyState
      title={title}
      action={
        view === 'all' ? (
          <Button variant="primary" asChild>
            <Link to="/compose">Write a post</Link>
          </Button>
        ) : undefined
      }
    >
      {text}
    </EmptyState>
  )
}

function LoadingRows() {
  return (
    <div role="status" aria-label="Loading activity" className="flex flex-col gap-4 px-4 py-5 sm:px-6">
      {Array.from({ length: 9 }, (_, index) => (
        <Skeleton key={index} className="h-5" />
      ))}
    </div>
  )
}
