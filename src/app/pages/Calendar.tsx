import { DndContext, DragOverlay, type Modifier, pointerWithin } from '@dnd-kit/core'
import { getEventCoordinates } from '@dnd-kit/utilities'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { ChevronLeft, ChevronRight, PanelRight } from 'lucide-react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import type { Post } from '@shared/contract'
import { AccountFilter } from '@/components/calendar/AccountFilter'
import { Agenda, AgendaRow } from '@/components/calendar/Agenda'
import { addDays, firstDayOfWeek, midnight, placeSearch, rangeInWords, readPlace, sameDay, shiftDate, type View, visibleRange } from '@/components/calendar/dates'
import { DraftList } from '@/components/calendar/Drafts'
import { FloatingPanel } from '@/components/calendar/FloatingPanel'
import { useMediaQuery, useNow } from '@/components/calendar/hooks'
import { MonthView } from '@/components/calendar/MonthView'
import { detailsTitle, PostButtons, PostDetails } from '@/components/calendar/PostDetails'
import { type ChannelMap, goesTo, placeInList, pollDelay, type PostsQuery, toneOf } from '@/components/calendar/posts'
import { SlabFace, slabTone } from '@/components/calendar/Slab'
import { type Drag, HANG, hangs, instructions, silent, useCalendarDrag } from '@/components/calendar/useCalendarDrag'
import { type PostActions, usePostActions } from '@/components/calendar/usePostActions'
import { WeekView } from '@/components/calendar/WeekView'
import { PageHeader } from '@/components/page'
import { Button, IconButton, Segmented } from '@/components/ui/button'
import { ErrorNotice, Spinner } from '@/components/ui/feedback'
import { api, keys } from '@/lib/api'
import { formatDay, formatTime, timeZoneName } from '@/lib/format'

const MOST_POSTS = 500
const HELD_HEIGHT = 56

/** What is open: one post, all posts of a day, or on phones the drafts. */
type Panel = { kind: 'post'; id: string } | { kind: 'day'; day: Date } | { kind: 'drafts' } | null

const postsQuery = (query: { from: number; to: number }) => ({
  queryKey: keys.posts(query),
  queryFn: () => api.posts({ ...query, limit: MOST_POSTS }),
})

export default function Calendar() {
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const now = useNow()
  const phone = useMediaQuery('(max-width: 47.99rem)')
  const roomForTray = useMediaQuery('(min-width: 75rem)')
  const stillness = useMediaQuery('(prefers-reduced-motion: reduce)')
  const [trayWanted, setTrayWanted] = useState<boolean | null>(null)
  const [account, setAccount] = useState<string | null>(null)
  const [panel, setPanel] = useState<Panel>(null)

  const place = readPlace(params, now)
  const view: View = phone ? 'week' : place.view
  const firstDay = firstDayOfWeek(navigator.language)
  const dateKey = place.date.getTime()
  const range = visibleRange(view, place.date, firstDay)

  const channelsQuery = useQuery({ queryKey: keys.channels(), queryFn: api.channels })
  const scheduled = useQuery({
    ...postsQuery({ from: range.from, to: range.to }),
    refetchInterval: ({ state }) => pollDelay(state.data ?? [], Date.now()),
  })
  const draftsQuery = useQuery({ queryKey: keys.posts({ status: 'draft' }), queryFn: () => api.posts({ status: 'draft', limit: MOST_POSTS }), refetchInterval: 60_000 })

  // The weeks or months on either side, so that going there shows posts at once.
  useEffect(() => {
    for (const by of [-1, 1] as const) {
      const { from, to } = visibleRange(view, shiftDate(view, new Date(dateKey), by), firstDay)
      void queryClient.prefetchQuery(postsQuery({ from, to }))
    }
  }, [queryClient, view, dateKey, firstDay])

  // The cache tells React a frame or two late. Until then this keeps a dropped post from flashing where it was.
  const [dropped, setDropped] = useState<Post | null>(null)
  useEffect(() => setDropped(null), [scheduled.data, draftsQuery.data])
  const settle = (list: Post[] | undefined, query: PostsQuery) => (list && dropped ? placeInList(list, query, dropped.id, dropped) : list)

  const channels = new Map((channelsQuery.data ?? []).map((channel) => [channel.id, channel]))
  const posts = (settle(scheduled.data, range) ?? []).filter((post) => post.status !== 'draft' && post.scheduledAt !== null && goesTo(post, account))
  const drafts = settle(draftsQuery.data, { status: 'draft' })?.filter((post) => goesTo(post, account))
  const actions = usePostActions(channels)
  const onDrop = (post: Post, at: number) => {
    setDropped({ ...post, status: 'scheduled', scheduledAt: at })
    void actions.drop(post, at)
  }
  const { drag, landed, spoken, surface, follow, context } = useCalendarDrag({ view, range, now, onDrop })

  const go = (next: { view?: View; date?: Date }) => {
    setPanel(null)
    setParams(placeSearch({ ...place, ...next }, now))
  }

  // A press outside closes the panel. That same press should not also start a new post.
  const wasOpen = useRef(false)
  const onWrite = (at: number) => {
    if (!wasOpen.current) navigate(`/compose?at=${at}`)
  }
  const openPost = (post: Post) => setPanel((last) => (last?.kind === 'post' && last.id === post.id ? null : { kind: 'post', id: post.id }))
  const openId = panel?.kind === 'post' ? panel.id : null

  const title = rangeInWords(view, place.date, range, phone)
  const trayOpen = !phone && (trayWanted ?? roomForTray)
  const draftsLabel = drafts ? `Drafts ${drafts.length}` : 'Drafts'
  const nothingAhead = scheduled.isSuccess && range.to > now && !posts.some((post) => post.scheduledAt! > now)
  const draftList = <DraftList drafts={drafts} error={draftsQuery.error} onRetry={() => draftsQuery.refetch()} still={phone} filtered={account !== null} channels={channels} openId={openId} onOpen={openPost} />
  const shared = { range, posts, channels, now, drag, surface, openId, onOpen: openPost, onWrite }

  return (
    <DndContext {...context} collisionDetection={pointerWithin} autoScroll={{ threshold: { x: 0, y: 0.12 } }} accessibility={{ announcements: silent, screenReaderInstructions: instructions }}>
      <div className={clsx('flex flex-col', !phone && 'h-[calc(100dvh-3.25rem)] min-h-120')} onPointerDownCapture={() => (wasOpen.current = panel !== null)}>
        <PageHeader title={title}>
          <div className="flex items-center gap-1 max-sm:w-full">
            <IconButton icon={ChevronLeft} label={view === 'week' ? 'Previous week' : 'Previous month'} onClick={() => go({ date: shiftDate(view, place.date, -1) })} />
            <Button size={phone ? 'md' : 'sm'} onClick={() => go({ date: midnight(now) })}>
              Today
            </Button>
            <IconButton icon={ChevronRight} label={view === 'week' ? 'Next week' : 'Next month'} onClick={() => go({ date: shiftDate(view, place.date, 1) })} />
            {phone ? (
              <Button className="ml-auto" onClick={() => setPanel({ kind: 'drafts' })}>
                {draftsLabel}
              </Button>
            ) : null}
          </div>
          {phone ? null : (
            <>
              <Segmented<View> label="View" value={view} onChange={(next) => go({ view: next })} options={[{ value: 'week', label: 'Week' }, { value: 'month', label: 'Month' }]} />
              <Button size="sm" icon={PanelRight} aria-expanded={trayOpen} aria-controls={trayOpen ? 'drafts' : undefined} onClick={() => setTrayWanted(!trayOpen)}>
                {draftsLabel}
              </Button>
            </>
          )}
        </PageHeader>

        <div className="flex items-center gap-4 px-4 pb-2.5 sm:px-6">
          <AccountFilter channels={channelsQuery.data ?? []} value={account} onChange={setAccount} />
          <p className="ml-auto flex shrink-0 items-center gap-4 text-sm text-muted max-sm:hidden">
            {scheduled.isPending ? (
              <span role="status" className="flex items-center gap-1.5">
                <Spinner /> Loading posts
              </span>
            ) : null}
            {nothingAhead && channels.size > 0 ? <span>Nothing booked{account ? ' for this account' : ''}. Press a {view === 'week' ? 'time' : 'day'} to write a post for it.</span> : null}
            <span>{timeZoneName()}</span>
          </p>
        </div>

        <Notices noAccounts={channelsQuery.data?.length === 0} full={scheduled.data?.length === MOST_POSTS} error={scheduled.error ?? channelsQuery.error} onRetry={() => void Promise.all([scheduled.refetch(), channelsQuery.refetch()])} />

        {phone ? (
          <Agenda key={range.from} range={range} date={place.date} posts={posts} channels={channels} now={now} onOpen={openPost} onNextWeek={() => go({ date: addDays(range.days[0]!, 7) })} />
        ) : (
          <div className="flex min-h-0 flex-1 gap-4 sm:px-6 sm:pb-6">
            <div className="flex min-w-0 flex-1 flex-col">
              {view === 'week' ? (
                <WeekView key={range.from} {...shared} loaded={!scheduled.isPending} onScaleChange={follow} />
              ) : (
                <MonthView {...shared} date={place.date} onOpenDay={(day) => setPanel({ kind: 'day', day })} onOpenWeek={(day) => go({ view: 'week', date: day })} />
              )}
            </div>
            {trayOpen ? (
              <aside id="drafts" aria-label="Drafts" className="-mx-2 flex w-60 shrink-0 flex-col gap-2 overflow-y-auto px-2 pb-2">
                <h2 className="pt-2.5 pb-1 font-semibold">Drafts</h2>
                {draftList}
              </aside>
            ) : null}
          </div>
        )}
      </div>

      <p role="status" aria-live="assertive" className="sr-only">
        {spoken}
      </p>
      <DragOverlay modifiers={drag && hangs(drag.post, view) ? [hangFromPointer] : undefined} dropAnimation={landed || stillness ? null : { duration: 180, easing: 'ease-out' }} zIndex={40}>
        {drag?.by === 'pointer' ? <Held drag={drag} width={surface.current?.slabWidth ?? 150} withDay={view === 'month'} channels={channels} /> : null}
      </DragOverlay>
      <OpenPanel panel={panel} setPanel={setPanel} posts={posts} drafts={drafts ?? []} channels={channels} now={now} sheet={phone} actions={actions} draftList={draftList} />
    </DndContext>
  )
}

function Notices({ noAccounts, full, error, onRetry }: { noAccounts: boolean; full: boolean; error: unknown; onRetry: () => void }) {
  if (error) return <ErrorNotice error={error} onRetry={onRetry} className="sm:mx-6 sm:mb-2" />
  if (noAccounts) {
    return (
      <p className="bg-surface px-4 py-2.5 max-sm:border-b max-sm:border-line sm:mx-6 sm:mb-2">
        No accounts yet, so nothing can go out.{' '}
        <Link to="/accounts" className="font-semibold underline underline-offset-2">
          Add an account
        </Link>
      </p>
    )
  }
  return full ? <p className="px-4 pb-2 text-muted sm:px-6">Only the first {MOST_POSTS} posts are shown. Switch to the week view to see the rest.</p> : null
}

/** The post under the pointer. It says the time it would get, or why it cannot go there. */
function Held({ drag, width, withDay, channels }: { drag: Drag; width: number; withDay: boolean; channels: ChannelMap }) {
  const { post, target } = drag
  const refused = target?.refused ?? null
  const time = target ? `${withDay ? `${formatDay(target.at)}, ` : ''}${formatTime(target.at)}` : undefined
  return (
    <div className={clsx('cursor-grabbing overflow-hidden rounded-slab shadow-float', refused ? 'bg-brick-wash text-brick-deep ring-2 ring-brick' : target ? slabTone.booked : slabTone[toneOf(post)])} style={{ width }}>
      <SlabFace post={post} channels={channels} width={width} height={HELD_HEIGHT} time={time} refused={refused} />
    </div>
  )
}

interface OpenPanelProps {
  panel: Panel
  setPanel: (panel: Panel) => void
  posts: Post[]
  drafts: Post[]
  channels: ChannelMap
  now: number
  sheet: boolean
  actions: PostActions
  draftList: ReactNode
}

function OpenPanel({ panel, setPanel, posts, drafts, channels, now, sheet, actions, draftList }: OpenPanelProps) {
  if (!panel) return null
  const close = () => setPanel(null)
  const cellOf = (day: Date) => document.querySelector(`[data-day="${day.getTime()}"]`)

  if (panel.kind === 'drafts') {
    return (
      <FloatingPanel title="Drafts" anchor={null} sheet={sheet} onClose={close}>
        {draftList}
      </FloatingPanel>
    )
  }
  if (panel.kind === 'day') {
    return (
      <FloatingPanel title={formatDay(panel.day)} anchor={cellOf(panel.day)} sheet={sheet} onClose={close}>
        <ol className="flex flex-col gap-1.5">
          {posts
            .filter((post) => sameDay(post.scheduledAt!, panel.day))
            .map((post) => (
              <li key={post.id}>
                <AgendaRow post={post} channels={channels} onOpen={() => setPanel({ kind: 'post', id: post.id })} />
              </li>
            ))}
        </ol>
      </FloatingPanel>
    )
  }

  const post = [...posts, ...drafts].find((item) => item.id === panel.id)
  if (!post) return null
  // In a full month cell the slab itself may be behind "3 more".
  const anchor = document.querySelector(`[data-post="${post.id}"]`) ?? (post.scheduledAt === null ? null : cellOf(midnight(post.scheduledAt)))
  const ask = async (question: () => Promise<boolean>) => {
    close()
    if (!(await question())) setPanel(panel)
  }
  return (
    <FloatingPanel title={detailsTitle(post)} anchor={anchor} sheet={sheet} onClose={close} footer={<PostButtons post={post} actions={actions} onDone={close} ask={(question) => void ask(question)} />}>
      <PostDetails post={post} channels={channels} now={now} actions={actions} onDone={close} />
    </FloatingPanel>
  )
}

const hangFromPointer: Modifier = ({ activatorEvent, activeNodeRect, transform }) => {
  const point = activatorEvent && getEventCoordinates(activatorEvent)
  if (!point || !activeNodeRect) return transform
  return { ...transform, x: transform.x + point.x - activeNodeRect.left - HANG, y: transform.y + point.y - activeNodeRect.top }
}
