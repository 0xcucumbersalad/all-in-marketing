import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { X } from 'lucide-react'
import { type ReactNode, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'
import { toast } from 'sonner'
import type { AdAccount, Channel, ConnectStatus } from '@shared/contract'
import { PLATFORM_IDS } from '@shared/platforms'
import { AccountRow, AdAccountRow } from '@/components/accounts/AccountRow'
import { BlueskyDialog } from '@/components/accounts/BlueskyDialog'
import { PickDialog } from '@/components/accounts/PickDialog'
import { connectErrorFallback, connectErrorText, SIGN_INS, type SignIn } from '@/components/accounts/words'
import { PageHeader, Panel } from '@/components/page'
import { Button, IconButton } from '@/components/ui/button'
import { EmptyState, ErrorNotice, Skeleton } from '@/components/ui/feedback'
import { api, keys, messageOf } from '@/lib/api'

export default function Accounts() {
  const channels = useQuery({ queryKey: keys.channels(), queryFn: api.channels })
  const status = useQuery({ queryKey: keys.connectStatus(), queryFn: api.connectStatus })
  const adAccounts = useQuery({ queryKey: keys.adAccounts(), queryFn: api.adAccounts })
  const [params, setParams] = useSearchParams()
  const [problem, setProblem] = useState(() => params.get('connect_error'))
  /** The handle to reconnect, or an empty string for a new account. */
  const [bluesky, setBluesky] = useState<string | null>(null)
  const pending = params.get('connect')

  // Taken out of the address, so a reload does not bring an old problem back.
  useEffect(() => {
    if (params.has('connect_error')) setParams({}, { replace: true })
  }, [params, setParams])

  const connectWith = (signIn: SignIn, handle = '') => {
    if (signIn.id === 'bluesky') setBluesky(handle)
    else window.location.assign(api.connectUrl(signIn.id))
  }

  const list = channels.data ?? []
  // Without the list, every section would claim to be empty.
  const sections = channels.isError && !channels.data ? [] : SIGN_INS
  const failed = [channels, status, adAccounts].filter((query) => query.error)
  return (
    <>
      <PageHeader title="Accounts" />
      <Panel>
        {problem ? <ProblemNotice code={problem} onDismiss={() => setProblem(null)} /> : null}
        {failed[0] ? <ErrorNotice error={failed[0].error} onRetry={() => failed.forEach((query) => void query.refetch())} /> : null}
        {status.data?.publicMedia === false ? (
          <p className="border-b border-line bg-sunken px-4 py-2.5 sm:px-6">
            Runsheet is running on a local address. Instagram and Threads fetch photos and videos from it, so posts with media to them need the deployed app.
          </p>
        ) : null}
        {channels.data?.length === 0 ? (
          <div className="border-b border-line *:px-4! *:py-6! sm:*:px-6!">
            <EmptyState title="No accounts yet" action={<AddDemoAccounts />}>
              Connect one below. To look around first, add demo accounts. Posts to them go to a feed inside Runsheet, never to the internet.
            </EmptyState>
          </div>
        ) : null}

        {sections.map((signIn) => (
          <SignInSection
            key={signIn.id}
            signIn={signIn}
            channels={channels.isPending ? null : list.filter((channel) => signIn.platforms.includes(channel.platform))}
            adAccounts={signIn.id === 'meta' ? (adAccounts.data ?? []) : []}
            status={status.data}
            onConnect={(handle) => connectWith(signIn, handle)}
          />
        ))}

        {list.length > 0 && PLATFORM_IDS.some((id) => !list.some((channel) => channel.isDemo && channel.platform === id)) ? (
          <Section title="Demo accounts" about="For trying things out. Posts to them go to a feed inside Runsheet, never to the internet." action={<AddDemoAccounts />} />
        ) : null}
      </Panel>

      <BlueskyDialog open={bluesky !== null} handle={bluesky || undefined} onClose={() => setBluesky(null)} />
      {pending ? <PickDialog key={pending} sessionId={pending} onClose={() => setParams({}, { replace: true })} /> : null}
    </>
  )
}

function ProblemNotice({ code, onDismiss }: { code: string; onDismiss: () => void }) {
  // Cancelling is a choice, not a failure.
  const colours = code === 'cancelled' ? 'bg-sunken' : 'bg-brick-wash text-brick-deep'
  return (
    <div role="alert" className={clsx('flex items-start justify-between gap-3 border-b border-line px-4 py-2 sm:px-6', colours)}>
      <p className="max-w-3xl py-1">{connectErrorText[code] ?? connectErrorFallback}</p>
      <IconButton icon={X} label="Dismiss" size="sm" onClick={onDismiss} />
    </div>
  )
}

function AddDemoAccounts() {
  const queryClient = useQueryClient()
  const add = useMutation({
    mutationFn: api.addDemoChannels,
    onSuccess: (added) => {
      toast.success(added.length === 1 ? 'Added 1 demo account' : `Added ${added.length} demo accounts`)
      return Promise.all([keys.channels(), keys.ads()].map((queryKey) => queryClient.invalidateQueries({ queryKey })))
    },
    onError: (error) => toast.error(messageOf(error)),
  })
  return (
    <Button busy={add.isPending} onClick={() => add.mutate()}>
      Add demo accounts
    </Button>
  )
}

/** What it is and how to connect on the left, the accounts on the right. */
function Section({ title, about, action, children }: { title: string; about: string; action: ReactNode; children?: ReactNode }) {
  return (
    <section aria-label={title} className="border-b border-line last:border-b-0 lg:grid lg:grid-cols-[19rem_minmax(0,1fr)] lg:gap-x-8">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 pt-4 pb-2 sm:px-6 lg:block lg:pb-4">
        <h2 className="text-lg font-semibold">{title}</h2>
        <p className="text-sm text-muted max-lg:order-last max-lg:col-span-2">{about}</p>
        <div className="lg:mt-2.5">{action}</div>
      </div>
      <div className="min-w-0 pb-2 lg:py-1.5">{children}</div>
    </section>
  )
}

interface SignInSectionProps {
  signIn: SignIn
  /** Null while loading. */
  channels: Channel[] | null
  adAccounts: AdAccount[]
  status: ConnectStatus | undefined
  onConnect: (handle?: string) => void
}

function SignInSection({ signIn, channels, adAccounts, status, onConnect }: SignInSectionProps) {
  const ready = signIn.id === 'bluesky' || Boolean(status?.[signIn.id])
  const rows = [...(channels ?? [])].sort((a, b) => signIn.platforms.indexOf(a.platform) - signIn.platforms.indexOf(b.platform))
  return (
    <Section title={signIn.title} about={signIn.about} action={ready ? <Button onClick={() => onConnect()}>{signIn.action}</Button> : null}>
      {channels === null ? (
        <div role="status" aria-label="Loading accounts" className="px-4 py-2 sm:px-6 lg:pl-0">
          <Skeleton className="h-9" />
        </div>
      ) : null}
      {rows.length + adAccounts.length > 0 ? (
        <ul className="divide-y divide-line">
          {rows.map((channel) => (
            <AccountRow key={channel.id} channel={channel} onReconnect={ready ? () => onConnect(channel.handle.replace(/^@/, '')) : null} />
          ))}
          {adAccounts.map((account) => (
            <AdAccountRow key={account.id} account={account} />
          ))}
        </ul>
      ) : null}
      {channels && ready && rows.length + adAccounts.length === 0 ? <Note>No accounts connected.</Note> : null}
      {status && !ready && signIn.secrets ? <MissingKeys secrets={signIn.secrets} title={signIn.title} /> : null}
    </Section>
  )
}

const Note = ({ children }: { children: ReactNode }) => <p className="max-w-3xl px-4 py-2.5 text-muted sm:px-6 lg:pl-0">{children}</p>

const MissingKeys = ({ secrets, title }: { secrets: [string, string]; title: string }) => (
  <Note>
    There are no keys for {title} yet, so accounts cannot be connected. Set <Code>{secrets[0]}</Code> and <Code>{secrets[1]}</Code> as described in <Code>docs/connecting-accounts.md</Code> in the
    repository.
  </Note>
)

const Code = ({ children }: { children: string }) => <code className="text-sm whitespace-nowrap text-ink">{children}</code>
