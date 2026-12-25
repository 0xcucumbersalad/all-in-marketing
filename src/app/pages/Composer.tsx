import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useLocation, useParams, useSearchParams } from 'react-router'
import type { Channel, Media, Post } from '@shared/contract'
import { PageHeader } from '@/components/page'
import { ErrorNotice, Skeleton } from '@/components/ui/feedback'
import { api, keys } from '@/lib/api'
import { isEditable } from '@/lib/status'
import { emptyDraft, fingerprint, fromPost, pick, toSaveInput } from '@/components/composer/draft'
import { Editor } from '@/components/composer/Editor'
import { type Backup, backups, lastAccounts, postLanguage } from '@/components/composer/local'
import { LostNotice } from '@/components/composer/Notices'
import type { SessionStart } from '@/components/composer/session'
import { readSuggestedTime } from '@/components/composer/times'

/** /compose starts a post, /compose/:id opens one. */
export default function Composer() {
  const { id } = useParams()
  const { key } = useLocation()
  // Following "Write a post" while on a new post starts another one.
  return id ? <OpenPost key={id} id={id} /> : <NewPost key={key} />
}

function useSuggestedTime() {
  const [params] = useSearchParams()
  const [at] = useState(() => readSuggestedTime(params.get('at'), Date.now()))
  return at
}

function NewPost() {
  const [params] = useSearchParams()
  const suggestedAt = useSuggestedTime()
  const mediaId = params.get('media')
  const channels = useQuery({ queryKey: keys.channels(), queryFn: api.channels })
  const library = useQuery({ queryKey: keys.media(), queryFn: api.media, enabled: mediaId !== null })
  const [lost, setLost] = useState(() => backups.lost())
  const [continued, setContinued] = useState<{ key: string; backup: Backup } | null>(null)

  if (channels.error && !channels.data) return <Failed error={channels.error} onRetry={() => channels.refetch()} />
  if (!channels.data || (mediaId && library.isPending)) return <Loading />

  const picture = mediaId ? library.data?.find((item) => item.id === mediaId) : undefined
  return (
    <Editor
      key={continued?.key ?? 'new'}
      channels={channels.data}
      suggestedAt={suggestedAt}
      start={() =>
        continued
          ? { draft: continued.backup.draft, post: null, key: continued.key, restored: { base: null, at: continued.backup.at } }
          : { draft: startDraft(channels.data, picture), post: null, key: backups.newKey() }
      }
      news={mediaId && !picture ? 'The file you started from is no longer in the library.' : undefined}
      banner={
        lost && !continued ? (
          <LostNotice
            backup={lost.backup}
            onContinue={() => setContinued(lost)}
            onDiscard={() => {
              backups.remove(lost.key)
              setLost(null)
            }}
          />
        ) : null
      }
    />
  )
}

function startDraft(channels: Channel[], picture: Media | undefined) {
  const last = new Set(lastAccounts.read())
  const usable = channels.filter((channel) => last.has(channel.id) && channel.status === 'active')
  return pick({ ...emptyDraft(), media: picture ? [picture] : [] }, usable, postLanguage.read())
}

function OpenPost({ id }: { id: string }) {
  const queryClient = useQueryClient()
  const suggestedAt = useSuggestedTime()
  const channels = useQuery({ queryKey: keys.channels(), queryFn: api.channels })
  // Under its own key and never cached: starting from an older copy would make
  // the first save look like a conflict, and later answers must not touch the editor.
  const opening = useQuery({
    queryKey: [...keys.post(id), 'opening'],
    queryFn: async () => {
      const post = await api.post(id)
      queryClient.setQueryData(keys.post(id), post)
      return post
    },
    gcTime: 0,
    staleTime: Infinity,
  })
  const [backup] = useState(() => backups.read(id))

  if (opening.error && !opening.data) return <Failed error={opening.error} onRetry={() => opening.refetch()} />
  if (channels.error && !channels.data) return <Failed error={channels.error} onRetry={() => channels.refetch()} />
  if (!channels.data || !opening.data) return <Loading />

  const post = opening.data
  const editable = isEditable(post.status)
  const unsaved = backup && editable && differs(backup, post) ? backup : null
  return (
    <Editor
      channels={channels.data}
      suggestedAt={suggestedAt}
      start={(): SessionStart => {
        if (unsaved) return { draft: unsaved.draft, post, key: id, restored: { base: unsaved.base, at: unsaved.at } }
        // `SentPost` offers what is left over from a post that has gone out.
        if (editable) backups.remove(id)
        return { draft: fromPost(post), post, key: id }
      }}
      news={unsaved && post.status === 'draft' ? 'Brought back text that had not been saved.' : undefined}
    />
  )
}

const altTexts = (media: Media[]) => JSON.stringify(media.map((item) => item.alt))
const differs = ({ draft }: Backup, post: Post) =>
  fingerprint(toSaveInput(draft)) !== fingerprint(toSaveInput(fromPost(post))) || altTexts(draft.media) !== altTexts(post.media)

function Failed({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <>
      <PageHeader title="Write a post" />
      <ErrorNotice error={error} onRetry={onRetry} className="sm:mx-6" />
    </>
  )
}

function Loading() {
  return (
    <div role="status" aria-label="Loading the composer">
      <PageHeader title="Write a post" />
      <div className="flex flex-col gap-3 bg-surface p-5 sm:mx-6">
        <Skeleton className="h-52" />
        {[0, 1, 2, 3].map((row) => (
          <Skeleton key={row} className="h-10" />
        ))}
      </div>
    </div>
  )
}
