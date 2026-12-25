import { useQueryClient } from '@tanstack/react-query'
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { type Ad, type AdStatus, adTotal } from '@shared/contract'
import { DemoTag } from '@/components/platform'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/overlay'
import { api, keys, messageOf, RequestError } from '@/lib/api'
import { timeZoneName } from '@/lib/format'
import { formatMoney } from '@shared/money'
import { currencyName } from './money'
import { audienceWords, currentStatus, dayAndTime, explainTotal, postLine, sentence } from './words'

const titles: Partial<Record<AdStatus, string>> = {
  paused: 'Start this ad?',
  active: 'This ad is already running',
  ended: 'This ad has ended',
}

/**
 * The one place where money is agreed to. It works from a copy of the ad, so a
 * refresh in the background cannot swap the numbers under someone's finger.
 * After any failure it loads the ad again before it offers the button again:
 * the numbers may have changed, or the ad may have started after all.
 */
export function StartDialog({ ad: opened, now, onClose }: { ad: Ad; now: number; onClose: () => void }) {
  const queryClient = useQueryClient()
  const [ad, setAd] = useState(opened)
  const [pending, setPending] = useState(false)
  /** `checked`: whether the ad could be loaded again after it went wrong. */
  const [failure, setFailure] = useState<{ error: unknown; checked: boolean } | null>(null)
  const notice = useRef<HTMLDivElement>(null)
  // State reaches the button a moment late. This holds back a second press at once.
  const locked = useRef(false)

  const total = adTotal(ad)
  const amount = formatMoney(total, ad.account.currency)
  const status = currentStatus(ad, now)
  const startable = status === 'paused'
  const unclear = failure !== null && !failure.checked

  // Focus leaves the button in the same step that enables it, so that a held
  // Enter key cannot agree to a total that has just appeared.
  useLayoutEffect(() => {
    if (!failure) return
    notice.current?.focus()
    locked.current = false
  }, [failure])

  const loadAgain = async (error: unknown) => {
    try {
      const ads = await queryClient.fetchQuery({ queryKey: keys.ads(), queryFn: api.ads, staleTime: 0, retry: false, networkMode: 'always' })
      const latest = ads.find(({ id }) => id === ad.id)
      if (!latest) {
        toast.error('This ad was deleted, so it was not started.')
        return onClose()
      }
      setAd(latest)
      setFailure({ error, checked: true })
    } catch {
      setFailure({ error, checked: false })
    }
  }

  const run = async (action: () => Promise<void>) => {
    if (locked.current) return
    locked.current = true
    setPending(true)
    await action()
    setPending(false)
  }

  // Not a mutation: those wait for a lost connection to return, which would start the ad later, unasked.
  const start = () =>
    run(async () => {
      try {
        const started = await api.activateAd(ad.id, total)
        queryClient.setQueryData<Ad[]>(keys.ads(), (ads) => ads?.map((other) => (other.id === started.id ? started : other)))
        void queryClient.invalidateQueries({ queryKey: keys.ads(), exact: true })
        toast.success(`Ad started. It can spend up to ${amount}.`)
        onClose()
      } catch (error) {
        await loadAgain(error)
      }
    })

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !pending && onClose()}
      title={titles[status] ?? 'This ad cannot be started'}
      footer={
        <>
          <Button onClick={onClose} disabled={pending}>
            {startable && !unclear ? 'Keep it paused' : 'Close'}
          </Button>
          {unclear ? (
            <Button variant="primary" busy={pending} onClick={() => run(() => loadAgain(failure.error))}>
              Check the ad again
            </Button>
          ) : startable ? (
            // A click with a count above one is the tail of a double-click, not a second decision.
            <Button variant="primary" busy={pending} onClick={(event) => event.detail <= 1 && start()}>
              Start and spend up to {amount}
            </Button>
          ) : null}
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {failure ? (
          <div ref={notice} tabIndex={-1} role="alert" className="flex flex-col gap-1 bg-plum-wash px-3 py-2 text-plum">
            <StartFailure error={failure.error} status={failure.checked ? status : null} />
          </div>
        ) : null}

        <p className="line-clamp-2">{postLine(ad.post)}</p>
        <dl className="flex flex-col gap-3">
          <Fact label="The most it can spend">
            <span className="block text-xl font-semibold">{amount}</span>
            <span className="text-muted">{explainTotal(ad, ad.account.currency)}</span>
            {ad.startAt <= now && startable ? <span className="block text-muted">This covers the whole run, including anything it spent before it was paused.</span> : null}
          </Fact>
          <Fact label="Dates">
            {ad.startAt <= now ? 'Now' : sentence(dayAndTime(ad.startAt))} until {dayAndTime(ad.endAt)}
            <span className="block text-sm text-muted">{timeZoneName()}</span>
          </Fact>
          <Fact label="Ad account">
            <span className="flex flex-wrap items-center gap-x-2">
              <span className="font-semibold">{ad.account.name}</span>
              {ad.account.isDemo ? <DemoTag /> : null}
              <span className="text-muted">{ad.account.externalId}</span>
            </span>
            <span className="block text-muted">{ad.account.isDemo ? 'A demo account, so no real money is spent.' : `Meta charges this account in ${currencyName(ad.account.currency)}.`}</span>
          </Fact>
          <Fact label="Audience">{audienceWords(ad.audience, { all: true })}</Fact>
        </dl>
      </div>
    </Dialog>
  )
}

/** `status` is what the ad turned out to be after the failure, or null when that could not be checked. */
function StartFailure({ error, status }: { error: unknown; status: AdStatus | null }) {
  const refused = error instanceof RequestError && error.status >= 400 && error.status < 500
  if (status === 'active') return <p className="font-semibold">The ad is running, with the numbers below.</p>
  return (
    <>
      <p className="font-semibold">{status || refused ? 'The ad was not started.' : 'The ad may have started. Check it before you try again.'}</p>
      <p>{messageOf(error)}</p>
      {status === 'paused' ? <p>The numbers below are up to date. Read them again before you start it.</p> : null}
    </>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-x-4 sm:grid-cols-[9.5rem_minmax(0,1fr)]">
      <dt className="text-sm text-muted sm:leading-[1.3125rem]">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  )
}
