import clsx from 'clsx'
import { useState } from 'react'
import type { BoostablePost } from '@shared/contract'
import { ChannelAvatar, DemoTag } from '@/components/platform'
import { Button } from '@/components/ui/button'
import { formatDay } from '@/lib/format'
import { PostThumb } from './parts'
import { postLine } from './words'

const FIRST = 5

export function PostPicker({ posts, value, onPick, error }: { posts: BoostablePost[]; value: string | null; onPick: (post: BoostablePost) => void; error?: string }) {
  const [all, setAll] = useState(() => posts.findIndex((post) => post.targetId === value) >= FIRST)
  const shown = all ? posts : posts.slice(0, FIRST)
  const mixed = new Set(posts.map((post) => post.channel.isDemo)).size > 1

  return (
    <div>
      <div role="radiogroup" aria-label="Post to promote" aria-invalid={Boolean(error)} aria-describedby={error ? 'post-error' : undefined} className="border-y border-line">
        {shown.map((post) => (
          <label
            key={post.targetId}
            className={clsx(
              'flex cursor-pointer items-center gap-3 border-b border-line px-2 py-2 last:border-b-0 has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-pine',
              post.targetId === value ? 'bg-pine-wash' : 'hover:bg-sunken',
            )}
          >
            <input type="radio" name="post" checked={post.targetId === value} onChange={() => onPick(post)} className="size-4 shrink-0 accent-pine outline-none" />
            <PostThumb post={post} className="size-11" />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-semibold">{postLine(post)}</span>
              <span className="flex items-center gap-1.5 text-sm text-muted">
                <span className="truncate">
                  {formatDay(post.publishedAt)}, {post.channel.displayName}
                </span>
                {mixed && post.channel.isDemo ? <DemoTag /> : null}
              </span>
            </span>
          </label>
        ))}
      </div>
      {error ? (
        <p id="post-error" className="mt-1 text-sm text-brick">
          {error}
        </p>
      ) : null}
      {posts.length > shown.length ? (
        <Button size="sm" className="mt-2" onClick={() => setAll(true)}>
          Show {posts.length - shown.length} older {posts.length - shown.length === 1 ? 'post' : 'posts'}
        </Button>
      ) : null}
    </div>
  )
}

/** Whole, unlike the thumbnails: a cropped picture would hide what people will see. */
function Picture({ src }: { src: string }) {
  const [broken, setBroken] = useState(false)
  if (broken) return <p className="mt-3 bg-sunken px-3 py-6 text-muted">The picture could not be loaded.</p>
  return <img src={src} alt="" onError={() => setBroken(true)} className="mt-3 max-h-64 w-full bg-sunken object-contain" />
}

/** Close to how it looks in the feed. Meta's own layout differs from phone to phone. */
export function PostPreview({ post }: { post: BoostablePost | undefined }) {
  if (!post) return <p className="self-start border border-dashed border-line-strong px-4 py-6 text-muted max-xl:hidden">Pick a post to see it here as an ad.</p>
  return (
    <figure aria-label="Preview of the ad" className="max-w-sm self-start border border-line">
      <div className="flex items-center gap-2.5 px-3 pt-3">
        <ChannelAvatar channel={{ ...post.channel, platform: 'facebook' }} size={32} />
        <div className="min-w-0 leading-tight">
          <p className="truncate font-semibold">{post.channel.displayName}</p>
          <p className="text-sm text-muted">Sponsored</p>
        </div>
      </div>
      {post.text ? <p className="line-clamp-5 px-3 pt-2 wrap-anywhere whitespace-pre-line">{post.text}</p> : null}
      {post.thumbnailUrl ? <Picture key={post.targetId} src={post.thumbnailUrl} /> : null}
      <figcaption className="px-3 py-2 text-sm">
        {post.externalUrl ? (
          <a href={post.externalUrl} target="_blank" rel="noreferrer" className="text-muted underline underline-offset-2 hover:text-ink">
            View the post
          </a>
        ) : (
          <span className="text-muted">Published {formatDay(post.publishedAt)}</span>
        )}
      </figcaption>
    </figure>
  )
}
