import { useMutation, useQueryClient } from '@tanstack/react-query'
import { type FormEvent, type ReactNode, useId, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import { type Ad, type AdAccount, adTotal, type BoostablePost } from '@shared/contract'
import { DemoTag } from '@/components/platform'
import { Button } from '@/components/ui/button'
import { ErrorNotice } from '@/components/ui/feedback'
import { Field, Input, Select } from '@/components/ui/field'
import { useLeaveGuard } from '@/components/useLeaveGuard'
import { api, keys } from '@/lib/api'
import { timeZoneName } from '@/lib/format'
import { formatMoney } from '@shared/money'
import { CountryPicker } from './CountryPicker'
import { accountsFor, type AdDraft, checkDraft, type DraftErrors, type DraftField, readRun, usablePosts, withDays, withEnd, withPost, withStart } from './draft'
import { currencyDigits, currencyName, currencySymbol, parseAmount } from './money'
import { PostPicker, PostPreview } from './PostPicker'
import { DAY_MS, dayAndTime, explainTotal, sentence } from './words'

const LENGTHS = [3, 7, 14, 30]
const AGES = Array.from({ length: 48 }, (_, index) => 18 + index)
const ageLabel = (age: number) => (age === 65 ? '65 and older' : String(age))

interface CreateAdProps {
  initial: AdDraft
  posts: BoostablePost[]
  accounts: AdAccount[]
  /** Said above the form, such as what changed since the first try. */
  notice?: ReactNode
}

export function CreateAd({ initial, posts: allPosts, accounts, notice }: CreateAdProps) {
  const posts = usablePosts(allPosts, accounts)
  const [opened] = useState(() => prefill(initial, posts, accounts))
  const [draft, setDraft] = useState(opened)
  // Problems are pointed out once someone has left a field or tried to go on, not while they type.
  const [left, setLeft] = useState<ReadonlySet<DraftField>>(new Set())
  const [tried, setTried] = useState(false)
  const form = useRef<HTMLFormElement>(null)
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const post = posts.find(({ targetId }) => targetId === draft.targetId)
  const choices = post ? accountsFor(post, accounts) : fittingAny(posts, accounts)
  const account = choices.find(({ id }) => id === draft.accountId)
  // With one possible account the currency is known before a post is picked.
  const currency = (account ?? (choices.length === 1 ? choices[0] : undefined))?.currency
  const checked = checkDraft(draft, post, account, Date.now())
  const errorFor = (field: DraftField) => (tried || left.has(field) ? checked.errors?.[field] : undefined)
  const leave = (field: DraftField) => () => setLeft((fields) => new Set(fields).add(field))
  const set = (change: Partial<AdDraft>) => setDraft((current) => ({ ...current, ...change }))

  /** Stops a second press before the button shows that it is busy. Success leaves the page, so only a failure clears it. */
  const sending = useRef(false)
  const create = useMutation({
    // Never held back until the connection returns: it would be made later, unasked.
    networkMode: 'always',
    mutationFn: api.createAd,
    onSuccess: (ad) => {
      queryClient.setQueryData<Ad[]>(keys.ads(), (ads) => (ads ? [ad, ...ads.filter((other) => other.id !== ad.id)] : ads))
      if (ad.status === 'failed') toast.error('The ad could not be created. The list says why.')
      else toast.success('Paused ad created')
      navigate('/ads', { state: { created: ad.id } })
    },
    onError: () => {
      sending.current = false
    },
    // After a failure too: the server keeps a failed ad in the list.
    onSettled: () => queryClient.invalidateQueries({ queryKey: keys.ads(), exact: true }),
  })

  const changed = JSON.stringify(draft) !== JSON.stringify(opened)
  useLeaveGuard({
    title: 'Leave this ad?',
    dirty: () => changed,
    // Once it is being created, it is in the list whether or not someone stays here.
    reason: () => (changed && !create.isPending ? 'It has not been created yet, and what you filled in will be lost.' : null),
  })

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (sending.current) return
    const { input, errors } = checkDraft(draft, post, account, Date.now())
    if (input) {
      sending.current = true
      return create.mutate(input)
    }
    setTried(true)
    requestAnimationFrame(() => focusFirst(form.current, errors))
  }

  const run = readRun(draft)
  const budget = currency ? parseAmount(draft.budget, currency).minor : undefined

  return (
    // A refusal can come back within a double-click or a held Enter key, and
    // each request leaves an ad behind. One press sends one.
    <form ref={form} noValidate onSubmit={submit} onKeyDown={(event) => event.key === 'Enter' && event.repeat && event.preventDefault()} className="grid grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_19rem] xl:grid-cols-[minmax(0,1fr)_21rem]">
      <div className="min-w-0 px-4 sm:px-5">
        {notice}
        <Step title="Post" field="post">
          <div className="grid grid-cols-[minmax(0,1fr)] gap-4 xl:grid-cols-[minmax(0,1fr)_18rem]">
            <PostPicker posts={posts} value={draft.targetId} onPick={(picked) => setDraft((current) => withPost(current, picked, accounts))} error={errorFor('post')} />
            <PostPreview post={post} />
          </div>
          {posts.length < allPosts.length ? <LeftOut count={allPosts.length - posts.length} demo={allPosts.find((other) => !posts.includes(other))?.channel.isDemo ?? false} /> : null}
        </Step>

        <Step title="Ad account" field="account">
          {choices.length === 1 && choices[0] ? (
            <AccountLine account={choices[0]} />
          ) : (
            <Field label="Who pays" error={errorFor('account')} className="max-w-96">
              <Select value={account?.id ?? ''} onChange={(event) => set({ accountId: event.target.value })} onBlur={leave('account')}>
                <option value="" disabled>
                  Choose an ad account
                </option>
                {choices.map((choice) => (
                  <option key={choice.id} value={choice.id}>
                    {choice.name} ({choice.currency}, {choice.isDemo ? 'demo' : choice.externalId})
                  </option>
                ))}
              </Select>
            </Field>
          )}
        </Step>

        <Step title="Daily budget" field="budget">
          <BudgetField value={draft.budget} currency={currency} error={errorFor('budget')} onChange={(text) => set({ budget: text })} onBlur={() => draft.budget && leave('budget')()} />
        </Step>

        <Step title="Dates" field="start">
          <div className="grid max-w-120 gap-3 sm:grid-cols-2">
            <Field label="Starts" error={errorFor('start')}>
              <Input
                type="datetime-local"
                max="9999-12-31T23:59"
                value={draft.start}
                onChange={(event) => {
                  const { value } = event.target
                  setDraft((current) => withStart(current, value))
                }}
                onBlur={leave('start')}
              />
            </Field>
            <Field label="Ends" error={errorFor('end')}>
              <Input
                type="datetime-local"
                max="9999-12-31T23:59"
                value={draft.end}
                onChange={(event) => {
                  const { value } = event.target
                  setDraft((current) => withEnd(current, value))
                }}
                onBlur={leave('end')}
              />
            </Field>
          </div>
          <div role="group" aria-label="Length" className="mt-3 flex flex-wrap gap-2">
            {LENGTHS.map((days) => (
              <Button
                key={days}
                size="sm"
                aria-pressed={run !== null && run.endAt - run.startAt === days * DAY_MS}
                onClick={() => setDraft((current) => withDays(current, days))}
                className="aria-pressed:border-ink aria-pressed:bg-ink aria-pressed:text-white"
              >
                {days} days
              </Button>
            ))}
          </div>
          <p className="mt-2 text-sm text-muted">Times are in {timeZoneName()}. Moving the start keeps the length.</p>
        </Step>

        <Step title="Audience" field="countries">
          <div className="flex max-w-120 flex-col gap-4">
            <CountryPicker value={draft.countries} onChange={(countries) => set({ countries })} error={errorFor('countries')} />
            <div data-field="ages">
              <div className="grid grid-cols-2 gap-3">
                <Field label="Youngest">
                  <Select value={draft.ageMin} aria-invalid={Boolean(checked.errors?.ages)} onChange={(event) => set({ ageMin: Number(event.target.value) })}>
                    {AGES.map((age) => (
                      <option key={age} value={age}>
                        {ageLabel(age)}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Oldest">
                  <Select value={draft.ageMax} aria-invalid={Boolean(checked.errors?.ages)} onChange={(event) => set({ ageMax: Number(event.target.value) })}>
                    {AGES.map((age) => (
                      <option key={age} value={age}>
                        {ageLabel(age)}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
              {checked.errors?.ages ? (
                <p role="alert" className="mt-1 text-sm text-brick">
                  {checked.errors.ages}
                </p>
              ) : null}
            </div>
          </div>
        </Step>
      </div>

      <aside
        aria-label="Total"
        className="max-lg:sticky max-lg:bottom-[calc(3.5rem+env(safe-area-inset-bottom))] max-lg:z-20 max-lg:border-t max-lg:border-line-strong max-lg:bg-surface md:max-lg:bottom-0 lg:border-l lg:border-line"
      >
        <div className="flex flex-col gap-3 px-4 py-3 sm:px-5 lg:sticky lg:top-13 lg:py-5">
          <div className="flex items-center justify-between gap-3 lg:flex-col lg:items-stretch">
            <Total run={run} budget={budget} currency={currency} />
            <Button type="submit" variant="primary" busy={create.isPending} onClick={(event) => event.detail > 1 && event.preventDefault()}>
              Create paused ad
            </Button>
          </div>
          <p className="text-sm text-muted">Nothing is spent until you start it, which is a separate step.</p>
          {create.isError ? <ErrorNotice error={create.error} className="max-lg:max-h-32 max-lg:overflow-y-auto" /> : null}
        </div>
      </aside>
    </form>
  )
}

/** Before a post is picked: the accounts that could go with any post on offer. */
const fittingAny = (posts: BoostablePost[], accounts: AdAccount[]) => accounts.filter((account) => posts.some((post) => post.channel.isDemo === account.isDemo))

/** Drops what is no longer on offer, and picks the post when there is only one. */
function prefill(draft: AdDraft, posts: BoostablePost[], accounts: AdAccount[]): AdDraft {
  const post = posts.find(({ targetId }) => targetId === draft.targetId) ?? (posts.length === 1 && !draft.targetId ? posts[0] : undefined)
  return post ? withPost(draft, post, accounts) : { ...draft, targetId: null, accountId: null }
}

const focusFirst = (form: HTMLFormElement | null, errors: DraftErrors) => {
  const sections: Record<DraftField, string> = { post: 'post', account: 'account', budget: 'budget', start: 'start', end: 'start', countries: 'countries', ages: 'ages' }
  const first = (Object.keys(sections) as DraftField[]).find((field) => errors[field])
  if (!first) return
  const section = form?.querySelector(`[data-field="${sections[first]}"]`)
  const control = section?.querySelector<HTMLElement>('[aria-invalid="true"]:is(input, select)') ?? section?.querySelector<HTMLElement>('input, select')
  control?.focus({ preventScroll: true })
  // The bar at the bottom of a phone would cover what the browser scrolls to by itself.
  control?.scrollIntoView({ block: 'center' })
}

function Step({ title, field, children }: { title: string; field: DraftField; children: ReactNode }) {
  const id = useId()
  return (
    <section data-field={field} aria-labelledby={id} className="grid grid-cols-[minmax(0,1fr)] gap-x-5 gap-y-3 border-b border-line py-5 last:border-b-0 md:grid-cols-[7rem_minmax(0,1fr)]">
      <h2 id={id} className="text-lg font-semibold">
        {title}
      </h2>
      <div className="min-w-0">{children}</div>
    </section>
  )
}

function AccountLine({ account }: { account: AdAccount }) {
  return (
    <p className="flex flex-wrap items-center gap-x-2">
      <span className="font-semibold">{account.name}</span>
      {account.isDemo ? <DemoTag /> : null}
      <span className="text-muted">
        {account.externalId}, {account.isDemo ? 'no real money is spent' : `pays in ${currencyName(account.currency)}`}
      </span>
    </p>
  )
}

function LeftOut({ count, demo }: { count: number; demo: boolean }) {
  const posts = `${count} ${demo ? 'demo' : 'real'} ${count === 1 ? 'post is' : 'posts are'} not listed`
  return (
    <p className="mt-3 text-sm text-muted">
      {posts}: {demo ? 'demo posts need a demo ad account' : 'real posts need a real ad account, which you can connect under Accounts'}.
    </p>
  )
}

interface BudgetFieldProps {
  value: string
  currency: string | undefined
  error?: string
  onChange: (text: string) => void
  onBlur: () => void
}

function BudgetField({ value, currency, error, onChange, onBlur }: BudgetFieldProps) {
  const hint = currency
    ? `In ${currencyName(currency)}${currencyDigits(currency) === 0 ? ', whole numbers only' : ''}. On a busy day Meta can spend more than this, and less on others.`
    : 'The ad account decides the currency.'
  return (
    <Field label="Amount a day" error={error} hint={hint} className="max-w-96">
      <span className="flex items-center gap-2">
        {currency ? <span className="shrink-0 text-lg font-semibold text-muted">{currencySymbol(currency)}</span> : null}
        <Input
          inputMode={currency && currencyDigits(currency) === 0 ? 'numeric' : 'decimal'}
          autoComplete="off"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onBlur={onBlur}
          className="max-w-40"
        />
      </span>
    </Field>
  )
}

function Total({ run, budget, currency }: { run: { startAt: number; endAt: number } | null; budget: number | undefined; currency: string | undefined }) {
  if (!run || budget === undefined || !currency) {
    return (
      <div className="min-w-0">
        <p className="text-sm text-muted">The most it can spend</p>
        <p className="lg:mt-1">{!run ? 'Set the dates to see it.' : 'Enter a daily budget to see it.'}</p>
      </div>
    )
  }
  const ad = { ...run, dailyBudget: budget }
  return (
    <div className="min-w-0" aria-live="polite">
      <p className="text-sm text-muted">The most it can spend</p>
      <p className="text-xl font-semibold lg:text-2xl">{formatMoney(adTotal(ad), currency)}</p>
      <p className="text-muted max-lg:text-sm">{explainTotal(ad, currency)}</p>
      <p className="mt-2 text-muted max-lg:hidden">
        {sentence(dayAndTime(run.startAt))} until {dayAndTime(run.endAt)}
      </p>
    </div>
  )
}
