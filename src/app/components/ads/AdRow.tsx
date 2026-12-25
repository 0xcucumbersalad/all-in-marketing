import { useMutation, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Pause, Play, RotateCcw, Trash2 } from 'lucide-react'
import { type MouseEvent, type ReactNode, useEffect, useRef } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { type Ad, adTotal } from '@shared/contract'
import { DemoTag } from '@/components/platform'
import { Button, IconButton } from '@/components/ui/button'
import { Tag } from '@/components/ui/feedback'
import { useConfirm } from '@/components/ui/overlay'
import { api, keys, messageOf, RequestError } from '@/lib/api'
import { adLabel, adTone } from '@/lib/status'
import { formatMoney } from '@shared/money'
import { PostThumb } from './parts'
import { audienceWords, currentStatus, daysAtBudget, postLine, runDates, timeLeft } from './words'

/** One set of columns for the heading and every row. Below xl the cells stack. */
const columns = 'xl:grid xl:grid-cols-[minmax(0,1fr)_5rem_6.5rem_10.5rem_9.5rem_11rem_8.5rem] xl:gap-x-4'

export function AdListHeading() {
  return (
    <div aria-hidden className={clsx(columns, 'hidden border-b border-line px-5 py-2 text-sm text-muted')}>
      <span>Post</span>
      <span>State</span>
      <span>Daily budget</span>
      <span>Dates</span>
      <span>Most it can spend</span>
      <span>Audience</span>
    </div>
  )
}

interface AdRowProps {
  ad: Ad
  now: number
  /** Just created, so it takes the focus. */
  focused: boolean
  /** Its start dialog is open. */
  starting: boolean
  onStart: () => void
}

export function AdRow({ ad, now, focused, starting, onStart }: AdRowProps) {
  const row = useRef<HTMLLIElement>(null)
  const status = currentStatus(ad, now)
  const { currency } = ad.account
  const left = timeLeft(ad, now)

  useEffect(() => {
    if (focused) row.current?.focus()
  }, [focused])

  return (
    <li ref={row} tabIndex={-1} className="border-b border-line px-4 py-4 last:border-b-0 focus-visible:-outline-offset-2 sm:px-5 xl:py-3">
      <div className={clsx(columns, 'flex flex-col gap-3 xl:items-start')}>
        <div className="flex min-w-0 items-start gap-3">
          <PostThumb post={ad.post} className="size-14" />
          <div className="min-w-0 flex-1">
            <p className="line-clamp-2 font-semibold">
              {ad.post.externalUrl ? (
                <a href={ad.post.externalUrl} target="_blank" rel="noreferrer" className="hover:underline">
                  {postLine(ad.post)}
                </a>
              ) : (
                postLine(ad.post)
              )}
            </p>
            <p className="flex items-center gap-1.5 text-sm text-muted">
              <span className="truncate">{ad.post.channel.displayName}</span>
              {ad.account.isDemo ? <DemoTag /> : null}
            </p>
          </div>
          <Tag tone={adTone[status]} className="mt-0.5 xl:hidden">
            {adLabel[status]}
          </Tag>
        </div>
        <div className="hidden pt-0.5 xl:block">
          <Tag tone={adTone[status]}>{adLabel[status]}</Tag>
        </div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4 xl:contents">
          <Cell label="Daily budget">{formatMoney(ad.dailyBudget, currency)}</Cell>
          <Cell label="Dates" note={left}>
            {runDates(ad)}
          </Cell>
          <Cell label="Most it can spend" note={daysAtBudget(ad, currency)}>
            {formatMoney(adTotal(ad), currency)}
          </Cell>
          <Cell label="Audience">
            <span title={audienceWords(ad.audience, { all: true })}>{audienceWords(ad.audience)}</span>
          </Cell>
        </dl>
        <Actions ad={ad} now={now} starting={starting} onStart={onStart} />
      </div>
      {status === 'failed' ? (
        <p className="mt-3 max-w-[90ch] bg-brick-wash px-3 py-2 wrap-anywhere whitespace-pre-line text-brick-deep">
          {ad.errorMessage ?? 'Meta turned this ad down without saying why. Try again, or look at the ad account in Meta Ads Manager.'}
        </p>
      ) : null}
    </li>
  )
}

function Cell({ label, note, children }: { label: string; note?: string | null; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-sm text-muted xl:sr-only">{label}</dt>
      <dd>
        {children}
        {note ? <span className="block text-sm text-muted">{note}</span> : null}
      </dd>
    </div>
  )
}

/** Long enough that whoever was creating it has gone. */
const STUCK_MS = 10 * 60_000

function Actions({ ad, now, starting, onStart }: Omit<AdRowProps, 'focused'>) {
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  const main = useRef<HTMLButtonElement>(null)
  const status = currentStatus(ad, now)
  const running = status === 'active'
  const line = postLine(ad.post)
  const refresh = () => queryClient.invalidateQueries({ queryKey: keys.ads(), exact: true })

  const pause = useMutation({
    networkMode: 'always',
    mutationFn: () => api.pauseAd(ad.id),
    onSuccess: (paused) => {
      queryClient.setQueryData<Ad[]>(keys.ads(), (ads) => ads?.map((other) => (other.id === paused.id ? paused : other)))
      toast.success('Ad paused')
    },
    onSettled: refresh,
  })
  const remove = useMutation({
    networkMode: 'always',
    mutationFn: () => api.deleteAd(ad.id),
    onSuccess: () => {
      queryClient.setQueryData<Ad[]>(keys.ads(), (ads) => ads?.filter((other) => other.id !== ad.id))
      toast.success('Ad deleted')
      document.getElementById('main')?.focus()
    },
    onError: (error) => toast.error(messageOf(error)),
    onSettled: refresh,
  })

  // The button loses its focus to the dialog, to being disabled while busy, and
  // when its row moves up or down the list. It gets it back once all is settled.
  const wasPressed = useRef(false)
  useEffect(() => {
    if (starting || pause.isPending || !wasPressed.current) return
    wasPressed.current = false
    if (document.activeElement === document.body) main.current?.focus()
  }, [starting, pause.isPending])
  const press = () => {
    wasPressed.current = true
    if (running) pause.mutate()
    else onStart()
  }

  const askToDelete = async ({ currentTarget: button }: MouseEvent<HTMLButtonElement>) => {
    const body = 'It is removed from Meta as well, and cannot be brought back. The post stays on your Page.'
    if (await confirm({ title: 'Delete this ad?', body, action: 'Delete ad', danger: true })) remove.mutate()
    else setTimeout(() => button.focus())
  }

  const deletable = !running && (status !== 'creating' || now - ad.createdAt > STUCK_MS)
  return (
    <div className="flex flex-col gap-2 xl:items-end">
      <div className="flex items-center gap-2 xl:gap-1">
        {running || status === 'paused' ? (
          <Button
            ref={main}
            size="sm"
            icon={running ? Pause : Play}
            busy={pause.isPending}
            aria-label={`${running ? 'Pause' : 'Start'} ad: ${line}`}
            onClick={press}
          >
            {running ? 'Pause' : 'Start'}
          </Button>
        ) : null}
        {status === 'failed' ? (
          <Button asChild size="sm">
            <Link to={`/ads?new&from=${encodeURIComponent(ad.id)}`} aria-label={`Try again: ${line}`}>
              <RotateCcw size={15} aria-hidden />
              Try again
            </Link>
          </Button>
        ) : null}
        {deletable ? (
          <>
            <Button size="sm" icon={Trash2} busy={remove.isPending} aria-label={`Delete ad: ${line}`} onClick={askToDelete} className="xl:hidden">
              Delete
            </Button>
            <IconButton icon={Trash2} size="sm" label={`Delete ad: ${line}`} title="Delete ad" disabled={remove.isPending} onClick={askToDelete} className="max-xl:hidden" />
          </>
        ) : null}
      </div>
      {pause.isError && running ? (
        <p role="alert" className="text-sm text-brick xl:text-right">
          {pause.error instanceof RequestError && pause.error.status >= 400 && pause.error.status < 500 ? 'Still running. ' : 'Not paused yet, as far as we know. '}
          {messageOf(pause.error)}
        </p>
      ) : null}
    </div>
  )
}
