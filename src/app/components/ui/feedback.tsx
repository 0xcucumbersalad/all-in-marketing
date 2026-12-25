import clsx from 'clsx'
import { CircleAlert } from 'lucide-react'
import type { ReactNode } from 'react'
import { messageOf, RequestError } from '@/lib/api'
import { Button } from './button'

export function Spinner({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={clsx('inline-block size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent motion-reduce:animate-none', className)}
    />
  )
}

export type Tone = 'neutral' | 'booked' | 'live' | 'done' | 'failed' | 'check'

const tones: Record<Tone, string> = {
  neutral: 'bg-sunken text-muted',
  booked: 'bg-pine-wash text-pine-deep',
  live: 'bg-marigold-wash text-marigold-deep',
  done: 'bg-sunken text-ink',
  failed: 'bg-brick-wash text-brick-deep',
  check: 'bg-plum-wash text-plum',
}

/** For a post's or target's state, use `postTone` / `targetTone` from lib/status. */
export function Tag({ tone = 'neutral', children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return (
    <span className={clsx('type-narrow inline-flex shrink-0 items-center gap-1 rounded-slab px-1.5 py-px text-xs font-semibold', tones[tone], className)}>
      {children}
    </span>
  )
}

/** An empty screen says what goes here and offers the one thing to do next. */
export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-3 px-5 py-10 sm:px-8">
      <h2 className="text-lg font-semibold">{title}</h2>
      {children ? <p className="max-w-prose text-muted">{children}</p> : null}
      {action}
    </div>
  )
}

/** Once signed out, trying again cannot help. `Shell` offers to sign in at the top of the page. */
export const canRetry = (error: unknown) => !(error instanceof RequestError && error.code === 'signed_out')

export function ErrorNotice({ error, onRetry, className }: { error: unknown; onRetry?: () => void; className?: string }) {
  return (
    <div role="alert" className={clsx('flex flex-wrap items-center gap-x-3 gap-y-2 bg-brick-wash px-3 py-2 text-brick-deep', className)}>
      <CircleAlert size={16} aria-hidden className="shrink-0" />
      <p className="min-w-0 flex-1">{messageOf(error)}</p>
      {onRetry && canRetry(error) ? (
        <Button size="sm" onClick={onRetry}>
          Try again
        </Button>
      ) : null}
    </div>
  )
}

/** Holds the shape of content that is loading. Size it with className. */
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={clsx('animate-pulse rounded-slab bg-line/60 motion-reduce:animate-none', className)} />
}
