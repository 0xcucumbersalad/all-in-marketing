import { useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Copy } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { toast } from 'sonner'
import type { Channel, Post, PostTarget } from '@shared/contract'
import { problemLink } from '@/components/activity/links'
import { PageHeader } from '@/components/page'
import { ChannelLabel } from '@/components/platform'
import { Button } from '@/components/ui/button'
import { ErrorNotice, Spinner, Tag } from '@/components/ui/feedback'
import { api, keys, messageOf } from '@/lib/api'
import { postLabel, postTone, targetLabel, targetTone } from '@/lib/status'
import { fromPost, toSaveInput } from './draft'
import { backups } from './local'
import { Previews } from './Previews'
import { whenInSentence } from './times'

/** A post that has started publishing: what went where, and nothing to edit. */
export function SentPost({ id, channels }: { id: string; channels: Channel[] }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const [leftover, setLeftover] = useState(() => backups.read(id))
  const query = useQuery({
    queryKey: keys.post(id),
    queryFn: () => api.post(id),
    refetchInterval: ({ state }) => (state.data?.status === 'publishing' ? 4_000 : false),
  })
  const post = query.data

  const openCopy = async (make: () => Promise<Post>) => {
    setBusy(true)
    try {
      const copy = await make()
      queryClient.setQueryData(keys.post(copy.id), copy)
      navigate(`/compose/${copy.id}`)
      return true
    } catch (error) {
      toast.error(messageOf(error))
      setBusy(false)
      return false
    }
  }
  const duplicate = async () => {
    if (await openCopy(() => api.duplicatePost(id))) toast('Post duplicated. This copy is a draft.')
  }
  const keepLeftover = async () => {
    if (leftover && (await openCopy(() => api.createPost(toSaveInput(leftover.draft))))) backups.remove(id)
  }
  const dropLeftover = () => {
    backups.remove(id)
    setLeftover(null)
  }

  return (
    <>
      <PageHeader title="Sent post">
        {post ? <Tag tone={postTone[post.status]}>{postLabel[post.status]}</Tag> : null}
        <Button asChild>
          <Link to="/activity">See it in Activity</Link>
        </Button>
        <Button icon={Copy} busy={busy} onClick={duplicate}>
          Duplicate
        </Button>
      </PageHeader>
      {query.error ? <ErrorNotice error={query.error} onRetry={() => query.refetch()} className="sm:mx-6" /> : null}
      {leftover ? (
        <div role="status" className="mb-3 flex flex-wrap items-center gap-2 bg-plum-wash px-4 py-2 text-plum sm:mx-6">
          <p className="min-w-0 flex-1">This post went out before your last changes were saved. They are still in this browser.</p>
          <Button size="sm" onClick={dropLeftover}>
            Discard them
          </Button>
          <Button size="sm" onClick={keepLeftover} disabled={busy}>
            Open them as a new draft
          </Button>
        </div>
      ) : null}
      {post ? (
        <div className="grid bg-surface sm:mx-6 sm:mb-6 lg:grid-cols-[minmax(0,1fr)_26rem] xl:grid-cols-[minmax(0,1fr)_42rem]">
          <section aria-label="Accounts" className="px-4 py-4 sm:px-5">
            <p className="text-muted">
              {post.scheduledAt ? `${post.targets.some((target) => target.status === 'published') ? 'Went out' : 'Was due'} ${whenInSentence(post.scheduledAt)}. ` : ''}
              {post.targets.some(needsPerson) ? 'What has been sent cannot be changed. Where it failed, you can fix it and try again in Activity.' : 'A post that has started publishing cannot be changed. Duplicate it to use it again.'}
            </p>
            <ul className="pt-3">
              {post.targets.map((target) => (
                <SentTarget key={target.id} target={target} channel={channels.find((channel) => channel.id === target.channelId)} />
              ))}
            </ul>
          </section>
          <section aria-label="Previews" className="bg-sunken">
            <Previews channels={channels} draft={fromPost(post)} />
          </section>
        </div>
      ) : query.isPending ? (
        <p role="status" className="flex items-center gap-2 p-6 text-muted">
          <Spinner /> Loading the post
        </p>
      ) : null}
    </>
  )
}

const needsPerson = ({ status }: PostTarget) => status === 'failed' || status === 'unknown'

function SentTarget({ target, channel }: { target: PostTarget; channel: Channel | undefined }) {
  return (
    <li className="border-t border-line py-2.5">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">{channel ? <ChannelLabel channel={channel} /> : <p className="font-semibold">Disconnected account</p>}</div>
        {target.externalUrl ? (
          <a href={target.externalUrl} target={target.externalUrl.startsWith('/') ? undefined : '_blank'} rel="noreferrer" className="shrink-0 text-sm font-semibold underline underline-offset-2">
            View post
          </a>
        ) : null}
        <Tag tone={targetTone[target.status]}>{targetLabel[target.status]}</Tag>
      </div>
      {target.errorMessage ? <p className={clsx('pt-1.5 pl-9.5 text-sm', target.status === 'unknown' ? 'text-plum' : 'text-brick')}>{target.errorMessage}</p> : null}
      {needsPerson(target) ? (
        <Link to={problemLink(target.id)} className="ml-9.5 inline-block pt-1 text-sm font-semibold underline underline-offset-2">
          {target.status === 'failed' ? 'Fix it in Activity' : 'Settle it in Activity'}
        </Link>
      ) : null}
    </li>
  )
}
