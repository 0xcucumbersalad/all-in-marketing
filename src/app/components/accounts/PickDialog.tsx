import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Megaphone } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import type { ConnectChoice } from '@shared/contract'
import { PLATFORMS } from '@shared/platforms'
import { ChannelLabel } from '@/components/platform'
import { Button } from '@/components/ui/button'
import { ErrorNotice, Skeleton, Tag } from '@/components/ui/feedback'
import { Checkbox } from '@/components/ui/field'
import { Dialog } from '@/components/ui/overlay'
import { api, keys } from '@/lib/api'
import { discardSignIn } from './requests'
import { accountLine } from './words'

const ORDER: ConnectChoice['platform'][] = ['facebook', 'instagram', 'x', 'bluesky', 'threads', 'meta_ads']
const accounts = (n: number) => (n === 1 ? '1 account' : `${n} accounts`)

/** What a sign-in at a platform found. Nothing is connected until it is picked here. */
export function PickDialog({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
  const queryClient = useQueryClient()
  const found = useQuery({ queryKey: ['connect-pending', sessionId], queryFn: () => api.connectChoices(sessionId), staleTime: Infinity, gcTime: 0 })
  const [chosen, setChosen] = useState<string[] | null>(null)

  const choices = found.data ?? []
  // Reconnecting is the likely reason that a known account turns up, so those start picked.
  const picked = chosen ?? choices.filter((choice) => choice.alreadyConnected || choices.length === 1).map((choice) => choice.key)
  const toggle = (key: string, on: boolean) => setChosen(on ? [...picked, key] : picked.filter((other) => other !== key))

  const save = useMutation({
    mutationFn: () => api.pickAccounts(sessionId, picked),
    onSuccess: () => {
      toast.success(`Connected ${accounts(picked.length)}`)
      for (const queryKey of [keys.channels(), keys.ads()]) void queryClient.invalidateQueries({ queryKey })
      onClose()
    },
  })
  const cancel = () => {
    if (save.isPending) return
    // It runs out by itself in 15 minutes if this does not get through.
    if (found.data) void discardSignIn(sessionId).catch(() => {})
    onClose()
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && cancel()}
      title={found.error ? 'Nothing to pick from' : 'Pick the accounts to connect'}
      description={found.data ? 'Runsheet can post only to the ones you pick. Picking one that is already here renews its sign-in.' : undefined}
      footer={
        found.error ? (
          <Button onClick={onClose}>Close</Button>
        ) : (
          <>
            {choices.length > 3 ? (
              <Button variant="ghost" className="mr-auto" onClick={() => setChosen(picked.length === choices.length ? [] : choices.map((choice) => choice.key))}>
                {picked.length === choices.length ? 'Pick none' : 'Pick all'}
              </Button>
            ) : null}
            <Button onClick={cancel}>Cancel</Button>
            <Button variant="primary" disabled={picked.length === 0} busy={save.isPending} onClick={() => save.mutate()}>
              {picked.length === 0 ? 'Connect' : `Connect ${accounts(picked.length)}`}
            </Button>
          </>
        )
      }
    >
      {found.error ? <ErrorNotice error={found.error} /> : null}
      {save.error ? <ErrorNotice error={save.error} className="mb-3" /> : null}
      {found.isPending ? (
        <div role="status" aria-label="Loading accounts" className="flex flex-col gap-2">
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      ) : null}
      {ORDER.map((platform) => (
        <ChoiceGroup key={platform} platform={platform} choices={choices.filter((choice) => choice.platform === platform)} picked={picked} onToggle={toggle} />
      ))}
    </Dialog>
  )
}

interface ChoiceGroupProps {
  platform: ConnectChoice['platform']
  choices: ConnectChoice[]
  picked: string[]
  onToggle: (key: string, on: boolean) => void
}

function ChoiceGroup({ platform, choices, picked, onToggle }: ChoiceGroupProps) {
  if (choices.length === 0) return null
  const title = platform === 'meta_ads' ? 'Ad accounts' : platform === 'facebook' ? 'Facebook Pages' : PLATFORMS[platform].name
  return (
    <fieldset className="mb-3 last:mb-0">
      <legend className="pb-1 text-sm font-semibold text-muted">{title}</legend>
      <ul className="divide-y divide-line border-y border-line">
        {choices.map((choice) => (
          <li key={choice.key}>
            <label htmlFor={choice.key} className="-mx-2 flex min-h-13 items-center gap-3 px-2 py-2 hover:bg-sunken">
              <Checkbox id={choice.key} checked={picked.includes(choice.key)} onCheckedChange={(on) => onToggle(choice.key, on === true)} />
              <span className="min-w-0 flex-1">
                <ChoiceName choice={choice} />
              </span>
              {choice.alreadyConnected ? <Tag>Already added</Tag> : null}
            </label>
          </li>
        ))}
      </ul>
    </fieldset>
  )
}

function ChoiceName({ choice }: { choice: ConnectChoice }) {
  const { platform } = choice
  if (platform !== 'meta_ads') return <ChannelLabel channel={{ ...choice, platform, handle: accountLine({ ...choice, platform }), isDemo: false }} size={32} />
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      <span className="flex size-8 shrink-0 items-center justify-center">
        <Megaphone size={18} aria-hidden />
      </span>
      <span className="flex min-w-0 flex-col leading-tight">
        <span className="truncate font-semibold">{choice.displayName}</span>
        <span className="truncate text-sm text-muted">{choice.handle}</span>
      </span>
    </span>
  )
}
