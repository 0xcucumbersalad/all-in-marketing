import { useQuery } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router'
import { toast } from 'sonner'
import type { Ad } from '@shared/contract'
import { AdListHeading, AdRow } from '@/components/ads/AdRow'
import { CreateAd } from '@/components/ads/CreateAd'
import { blockerFor, draftFrom, newDraft } from '@/components/ads/draft'
import { CannotCreate, useNow } from '@/components/ads/parts'
import { StartDialog } from '@/components/ads/StartDialog'
import { sortAds } from '@/components/ads/words'
import { PageHeader, Panel } from '@/components/page'
import { Button } from '@/components/ui/button'
import { EmptyState, ErrorNotice, Skeleton } from '@/components/ui/feedback'
import { api, keys } from '@/lib/api'

const useAds = () =>
  useQuery({
    queryKey: keys.ads(),
    queryFn: api.ads,
    // Meta reviews and ends ads on its own time.
    refetchInterval: ({ state }) => (state.data?.some((ad) => ad.status === 'creating') ? 5_000 : 60_000),
  })
const useAccounts = () => useQuery({ queryKey: keys.adAccounts(), queryFn: api.adAccounts })
const usePosts = () => useQuery({ queryKey: keys.boostable(), queryFn: api.boostablePosts })

/** `/ads` lists. `/ads?new` makes one, with `&post=<target id>` or `&from=<ad id>` to fill it in. */
export default function Ads() {
  const [params] = useSearchParams()
  return params.has('new') ? <NewAd key={params.toString()} postId={params.get('post')} fromId={params.get('from')} /> : <AdList />
}

function AdList() {
  const ads = useAds()
  const now = useNow()
  const location = useLocation()
  const created = (location.state as { created?: string } | null)?.created
  const [starting, setStarting] = useState<Ad | null>(null)
  const openStart = (ad: Ad) => {
    // On a phone, "Paused ad created" would sit on top of the dialog's buttons.
    toast.dismiss()
    setStarting(ad)
  }

  return (
    <>
      <PageHeader title="Ads">
        {ads.data?.length ? (
          <Button asChild variant="primary">
            <Link to="/ads?new">
              <Plus size={16} aria-hidden />
              Create an ad
            </Link>
          </Button>
        ) : null}
      </PageHeader>
      <Panel>
        {ads.error ? <ErrorNotice error={ads.error} onRetry={() => ads.refetch()} /> : null}
        {ads.isPending ? <Loading rows={3} /> : null}
        {ads.data?.length === 0 ? <NoAds /> : null}
        {ads.data?.length ? (
          <>
            <AdListHeading />
            <ul aria-label="Ads">
              {sortAds(ads.data, now).map((ad) => (
                <AdRow key={ad.id} ad={ad} now={now} focused={ad.id === created} starting={ad.id === starting?.id} onStart={() => openStart(ad)} />
              ))}
            </ul>
          </>
        ) : null}
      </Panel>
      {starting ? <StartDialog key={starting.id} ad={starting} now={now} onClose={() => setStarting(null)} /> : null}
    </>
  )
}

function NoAds() {
  const accounts = useAccounts()
  const posts = usePosts()
  const error = accounts.error ?? posts.error
  if (error) return <ErrorNotice error={error} onRetry={() => Promise.all([accounts.refetch(), posts.refetch()])} />
  if (!accounts.data || !posts.data) return <Loading rows={1} />
  const blocker = blockerFor(posts.data, accounts.data)
  if (blocker) return <CannotCreate reason={blocker} />
  return (
    <EmptyState
      title="No ads yet"
      action={
        <Button asChild variant="primary">
          <Link to="/ads?new">Create an ad</Link>
        </Button>
      }
    >
      Take a post that is already on your Facebook Page and show it to more people, with a daily budget, an end date and the countries you choose.
    </EmptyState>
  )
}

function NewAd({ postId, fromId }: { postId: string | null; fromId: string | null }) {
  const ads = useAds()
  const accounts = useAccounts()
  const posts = usePosts()
  const failed = [ads, accounts, posts].filter((query) => query.error && !query.data)

  // Keyboard and screen reader users start at the top of the form, not at the button they left.
  useEffect(() => {
    document.getElementById('main')?.focus()
  }, [])

  return (
    <>
      <PageHeader title={fromId ? 'Try the ad again' : 'Create an ad'}>
        <Button asChild>
          <Link to="/ads">Cancel</Link>
        </Button>
      </PageHeader>
      <Panel>
        {failed[0] ? (
          <ErrorNotice error={failed[0].error} onRetry={() => Promise.all(failed.map((query) => query.refetch()))} />
        ) : ads.data && accounts.data && posts.data ? (
          <NewAdForm ads={ads.data} accounts={accounts.data} posts={posts.data} postId={postId} fromId={fromId} />
        ) : (
          <Loading rows={4} />
        )}
      </Panel>
    </>
  )
}

interface NewAdFormProps extends Pick<Parameters<typeof CreateAd>[0], 'posts' | 'accounts'> {
  ads: Ad[]
  postId: string | null
  fromId: string | null
}

function NewAdForm({ ads, accounts, posts, postId, fromId }: NewAdFormProps) {
  const [opened] = useState(Date.now)
  const blocker = blockerFor(posts, accounts)
  if (blocker) return <CannotCreate reason={blocker} />

  const source = ads.find((ad) => ad.id === fromId)
  if (source) return <CreateAd posts={posts} accounts={accounts} initial={draftFrom(source, opened)} notice={<RetryNotice ad={source} moved={source.startAt <= opened} />} />
  const last = ads.reduce<Ad | undefined>((latest, ad) => (!latest || ad.createdAt > latest.createdAt ? ad : latest), undefined)
  return <CreateAd posts={posts} accounts={accounts} initial={{ ...newDraft(opened, last), targetId: postId }} />
}

function RetryNotice({ ad, moved }: { ad: Ad; moved: boolean }) {
  return (
    <div className="mt-4 flex flex-col gap-1 bg-brick-wash px-3 py-2 text-brick-deep">
      <p className="font-semibold">What went wrong the first time</p>
      <p className="max-w-[90ch] wrap-anywhere whitespace-pre-line">{ad.errorMessage ?? 'Meta turned the ad down without saying why.'}</p>
      <p>
        The settings below are the same{moved ? ', except that the dates now start tomorrow because the old start has passed' : ''}. Change what the message is about, then create it again.
      </p>
    </div>
  )
}

function Loading({ rows }: { rows: number }) {
  return (
    <div role="status" aria-label="Loading" className="flex flex-col gap-4 p-5">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex items-center gap-3">
          <Skeleton className="size-14" />
          <div className="flex flex-1 flex-col gap-2">
            <Skeleton className="h-4 w-3/5" />
            <Skeleton className="h-3 w-1/4" />
          </div>
        </div>
      ))}
    </div>
  )
}
