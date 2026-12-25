import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Ellipsis, Megaphone, RefreshCw, ShieldCheck, Unplug } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import type { AdAccount, Channel } from '@shared/contract'
import { PLATFORMS } from '@shared/platforms'
import { ChannelLabel, DemoTag } from '@/components/platform'
import { Button, IconButton } from '@/components/ui/button'
import { Tag } from '@/components/ui/feedback'
import { Menu, type MenuItem, useConfirm } from '@/components/ui/overlay'
import { api, keys, messageOf, RequestError } from '@/lib/api'
import { accountLine, signInState } from './words'

const textLink = 'font-semibold underline underline-offset-2 hover:text-pine'

/** Name on the left, state in the middle, actions on the right. On phones the state goes under the name. */
function Row({ name, state, actions }: { name: ReactNode; state: ReactNode; actions?: ReactNode }) {
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 px-4 py-2.5 sm:px-6 lg:min-h-14 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)_8rem] lg:pl-0">
      {name}
      <div className="text-muted max-lg:order-last max-lg:col-span-2 max-lg:pl-10.5">{state}</div>
      <div className="flex min-h-7 items-center justify-end gap-1">{actions}</div>
    </li>
  )
}

export function AccountRow({ channel, onReconnect }: { channel: Channel; onReconnect: (() => void) | null }) {
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  const state = signInState(channel)
  const platform = PLATFORMS[channel.platform].name
  const who = `${channel.displayName} on ${platform}`

  const check = useMutation({
    mutationFn: () => api.checkChannel(channel.id),
    onSuccess: (checked) => {
      if (checked.status === 'active') toast.success(`Checked ${who}: no problem found`)
      else toast.error(`${who} needs reconnecting`)
    },
    onError: (error) => toast.error(messageOf(error)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: keys.channels() }),
  })

  const disconnect = useMutation({
    mutationFn: async () => {
      const sure = await confirm({
        title: `Disconnect ${who}?`,
        body: channel.isDemo
          ? 'You can add it again at any time. What it posted stays in Activity.'
          : `Runsheet deletes the saved sign-in and can no longer post there. What it published stays on ${platform} and in Activity.`,
        action: 'Disconnect',
        danger: true,
      })
      if (!sure) return false
      try {
        await api.disconnectChannel(channel.id)
      } catch (error) {
        if (!(error instanceof RequestError && error.code === 'has_scheduled')) throw error
        const anyway = await confirm({
          title: 'Posts are waiting for this account',
          body: `${error.message} Disconnecting takes the account out of them. A post with no other account goes back to drafts.`,
          action: 'Disconnect anyway',
          danger: true,
        })
        if (!anyway) return false
        await api.disconnectChannel(channel.id, true)
      }
      return true
    },
    onSuccess: (done) => {
      if (!done) return
      toast.success(`Disconnected ${who}`)
      for (const queryKey of [keys.channels(), keys.posts(), keys.activity()]) void queryClient.invalidateQueries({ queryKey })
    },
    onError: (error) => toast.error(messageOf(error)),
  })

  const items: MenuItem[] = [
    ...(state.reconnect ? [{ label: 'Check sign-in', icon: ShieldCheck, onSelect: () => check.mutate() }] : []),
    ...(!state.reconnect && onReconnect && !channel.isDemo ? [{ label: 'Reconnect', icon: RefreshCw, onSelect: onReconnect }] : []),
    { label: 'Disconnect', icon: Unplug, danger: true, onSelect: () => disconnect.mutate() },
  ]

  return (
    <Row
      name={<ChannelLabel channel={{ ...channel, handle: accountLine(channel) }} size={32} />}
      state={
        channel.isDemo ? (
          <span>
            Posts go to the <Link to="/demo-feed" className={textLink}>demo feed</Link>
          </span>
        ) : (
          <>
            {state.tone ? <Tag tone={state.tone}>{state.label}</Tag> : <span>{state.label}</span>}
            {state.detail ? <p className="mt-0.5 text-sm text-ink">{state.detail}</p> : null}
          </>
        )
      }
      actions={
        <>
          {state.reconnect && !channel.isDemo ? (
            <Button size="sm" onClick={onReconnect ?? undefined} disabled={!onReconnect} aria-label={`Reconnect ${who}`}>
              Reconnect
            </Button>
          ) : (
            <Button size="sm" variant="ghost" busy={check.isPending} onClick={() => check.mutate()} aria-label={`Check ${who}`}>
              Check
            </Button>
          )}
          <Menu trigger={<IconButton size="sm" icon={Ellipsis} label={`More for ${who}`} />} items={items} />
        </>
      }
    />
  )
}

/** Ad accounts come with the Meta sign-in and are only used on the Ads screen. */
export function AdAccountRow({ account }: { account: AdAccount }) {
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  const disconnect = useMutation({
    mutationFn: async () => {
      const sure = await confirm({
        title: `Disconnect the ad account ${account.name}?`,
        body: 'Runsheet deletes the saved sign-in and can no longer create or change ads there. Ads you already made stay in Meta Ads Manager.',
        action: 'Disconnect',
        danger: true,
      })
      if (sure) await api.disconnectAdAccount(account.id)
      return sure
    },
    onSuccess: (done) => {
      if (!done) return
      toast.success(`Disconnected ${account.name}`)
      return queryClient.invalidateQueries({ queryKey: keys.ads() })
    },
    onError: (error) => toast.error(messageOf(error)),
  })

  return (
    <Row
      name={
        <span className="flex min-w-0 items-center gap-2.5">
          <span className="flex size-8 shrink-0 items-center justify-center">
            <Megaphone size={18} aria-hidden />
          </span>
          <span className="flex min-w-0 flex-col leading-tight">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="truncate font-semibold">{account.name}</span>
              {account.isDemo ? <DemoTag /> : null}
            </span>
            <span className="truncate text-sm text-muted">Ad account in {account.currency}</span>
          </span>
        </span>
      }
      state={
        <span>
          Used for <Link to="/ads" className={textLink}>ads</Link>
        </span>
      }
      actions={
        account.isDemo ? null : (
          <Menu
            trigger={<IconButton size="sm" icon={Ellipsis} label={`More for ${account.name}`} />}
            items={[{ label: 'Disconnect', icon: Unplug, danger: true, onSelect: () => disconnect.mutate() }]}
          />
        )
      }
    />
  )
}
