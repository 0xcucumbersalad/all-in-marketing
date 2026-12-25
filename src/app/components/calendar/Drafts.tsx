import type { Post } from '@shared/contract'
import { MediaThumb } from '@/components/MediaThumb'
import { ErrorNotice, Skeleton } from '@/components/ui/feedback'
import { type ChannelMap, excerpt, platformsOf } from './posts'
import { Marks, Slab } from './Slab'

interface DraftListProps {
  drafts: Post[] | undefined
  error: unknown
  onRetry: () => void
  /** An account is picked, so an empty list does not mean there are no drafts. */
  filtered: boolean
  channels: ChannelMap
  openId: string | null
  onOpen: (post: Post) => void
  /** On phones nothing is dragged. */
  still: boolean
}

/** Posts without a time. Each can be dragged onto the calendar. */
export function DraftList({ drafts, error, onRetry, filtered, channels, openId, onOpen, still }: DraftListProps) {
  if (!drafts) {
    if (error) return <ErrorNotice error={error} onRetry={onRetry} />
    return (
      <div role="status" aria-label="Loading drafts" className="flex flex-col gap-2">
        <Skeleton className="h-16" />
        <Skeleton className="h-16" />
      </div>
    )
  }
  if (drafts.length === 0) {
    return <p className="text-muted">{filtered ? 'No drafts for this account.' : 'No drafts. A post saved without a time waits here until you give it one.'}</p>
  }
  return (
    <ul className="flex flex-col gap-2">
      {drafts.map((post) => {
        const platforms = platformsOf(post, channels)
        const thumb = post.media[0]
        return (
          <li key={post.id}>
            <Slab post={post} channels={channels} open={openId === post.id} onOpen={onOpen} still={still} className="relative w-full">
              <span className="flex gap-2.5 p-2.5">
                <span className="flex min-w-0 flex-1 flex-col items-start gap-1.5">
                  <span className="type-narrow line-clamp-3 text-sm break-words">{excerpt(post)}</span>
                  {platforms.length > 0 ? <Marks platforms={platforms} size={12} /> : <span className="type-narrow text-sm text-muted">No accounts picked</span>}
                </span>
                {thumb ? (
                  <span className="h-14 w-11 shrink-0 overflow-hidden rounded-slab">
                    <MediaThumb media={thumb} />
                  </span>
                ) : null}
              </span>
            </Slab>
          </li>
        )
      })}
    </ul>
  )
}
