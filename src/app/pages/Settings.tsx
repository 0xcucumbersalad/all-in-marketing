import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ReactNode, useEffect } from 'react'
import { Link, useLocation } from 'react-router'
import { toast } from 'sonner'
import type { Settings as SettingsData } from '@shared/contract'
import { PageHeader, Panel, Section } from '@/components/page'
import { CopyValue } from '@/components/settings/CopyValue'
import { GUIDES } from '@/components/settings/guides'
import { KeysSection } from '@/components/settings/KeysSection'
import { Button } from '@/components/ui/button'
import { ErrorNotice, Skeleton } from '@/components/ui/feedback'
import { api, keys, messageOf } from '@/lib/api'

const textLink = 'font-semibold underline underline-offset-2 hover:text-pine'

export default function Settings() {
  const settings = useQuery({ queryKey: keys.settings(), queryFn: api.settings })
  const { hash } = useLocation()
  const loaded = Boolean(settings.data)

  // The router does not scroll to #x by itself, and the section is only there once loaded.
  useEffect(() => {
    if (loaded && hash) document.getElementById(hash.slice(1))?.scrollIntoView()
  }, [loaded, hash])

  return (
    <>
      <PageHeader title="Settings" />
      <Panel>
        {settings.error ? <ErrorNotice error={settings.error} onRetry={() => void settings.refetch()} /> : null}
        {settings.isPending ? (
          <div role="status" aria-label="Loading settings" className="flex flex-col gap-3 p-4 sm:p-6">
            <Skeleton className="h-9 max-w-xl" />
            <Skeleton className="h-40" />
            <Skeleton className="h-40" />
          </div>
        ) : null}
        {settings.data ? (
          <>
            <div className="border-b border-line px-4 py-4 sm:px-6">
              <p className="max-w-3xl">
                X, Meta and Threads only let Runsheet post through an app that you register with them, once. Its keys go here. Bluesky needs none, so <Link to="/accounts" className={textLink}>connect it under Accounts</Link>.
              </p>
            </div>
            <AddressSection settings={settings.data} />
            {GUIDES.map((guide) => (
              <KeysSection key={guide.id} guide={guide} app={settings.data.apps[guide.id]} note={addressNote(guide.id, settings.data)} />
            ))}
          </>
        ) : null}
      </Panel>
    </>
  )
}

/** What stands in the way at a local address, which is different for each platform. */
function addressNote(id: string, { address, addressIsPublic }: SettingsData): ReactNode {
  if (addressIsPublic) return undefined
  if (id !== 'x') return 'This needs an address on the internet, so set it up in the deployed app. Keys and accounts saved here stay in this copy.'
  const { hostname, port } = new URL(address)
  if (hostname !== 'localhost') return undefined
  const other = `http://127.0.0.1${port ? `:${port}` : ''}`
  return (
    <>
      X does not send people back to localhost. Open{' '}
      <a href={`${other}/settings`} className={textLink}>
        {other}
      </a>{' '}
      instead, sign in there, and make it the app address.
    </>
  )
}

function AddressSection({ settings }: { settings: SettingsData }) {
  const queryClient = useQueryClient()
  const here = window.location.origin
  const move = useMutation({
    mutationFn: api.useThisAddress,
    onSuccess: (next) => {
      queryClient.setQueryData(keys.settings(), next)
      void queryClient.invalidateQueries({ queryKey: keys.connectStatus() })
      toast.success('App address changed')
    },
    onError: (error) => toast.error(messageOf(error)),
  })
  return (
    <Section title="App address" about="Platforms send you back here after you approve, and Meta downloads photos and videos from it.">
      <div className="flex max-w-2xl flex-col items-start gap-3 px-4 pt-1 pb-3 sm:px-6 lg:py-2.5 lg:pl-0">
        <CopyValue value={settings.address} label="app address" />
        {settings.address === here ? null : (
          <>
            <p>
              You are at <span className="font-semibold wrap-anywhere">{here}</span>. Accounts can only be connected from the app address. If you change it, the callback addresses below change too, so update them at each platform.
            </p>
            <Button busy={move.isPending} onClick={() => move.mutate()}>
              Use {new URL(here).host}
            </Button>
          </>
        )}
      </div>
    </Section>
  )
}
