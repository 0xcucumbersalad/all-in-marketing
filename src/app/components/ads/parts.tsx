import { FileText, ImageOff } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import type { BoostablePost } from '@shared/contract'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/feedback'
import type { Blocker } from './draft'

/** The current time, refreshed every minute so "5 hours left" stays true. */
export function useNow(): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])
  return now
}

/** The post's picture, or a page icon for posts that are only text. Give it a size. */
export function PostThumb({ post, className }: { post: BoostablePost; className: string }) {
  const [broken, setBroken] = useState(false)
  const Icon = broken ? ImageOff : FileText
  return (
    <span className={`flex shrink-0 items-center justify-center overflow-hidden rounded-slab bg-sunken text-muted ${className}`}>
      {post.thumbnailUrl && !broken ? (
        <img src={post.thumbnailUrl} alt="" loading="lazy" decoding="async" onError={() => setBroken(true)} className="size-full object-cover" />
      ) : (
        <Icon size={18} aria-hidden />
      )}
    </span>
  )
}

const blocked: Record<Blocker, { title: string; text: string; to: string; action: string }> = {
  no_account: {
    title: 'Connect an ad account first',
    text: 'Ads are paid for by a Meta ad account. Once one is connected, any post published to your Facebook Page can become an ad.',
    to: '/accounts',
    action: 'Go to accounts',
  },
  no_post: {
    title: 'No published Facebook posts yet',
    text: 'An ad promotes a post that is already on your Facebook Page. Publish one, then come back to give it a budget, dates and an audience.',
    to: '/compose',
    action: 'Write a post',
  },
  no_match: {
    title: 'Your posts and ad accounts do not go together',
    text: 'Demo posts can only be promoted from a demo ad account, and real posts from a real one. Connect the kind that is missing.',
    to: '/accounts',
    action: 'Go to accounts',
  },
}

export function CannotCreate({ reason }: { reason: Blocker }) {
  const { title, text, to, action } = blocked[reason]
  return (
    <EmptyState
      title={title}
      action={
        <Button asChild variant="primary">
          <Link to={to}>{action}</Link>
        </Button>
      }
    >
      {text}
    </EmptyState>
  )
}
