import clsx from 'clsx'
import { X } from 'lucide-react'
import type { Channel } from '@shared/contract'
import { PLATFORMS } from '@shared/platforms'
import { PlatformMark } from '@/components/platform'

/** One account at a time, or all of them. */
export function AccountFilter({ channels, value, onChange }: { channels: Channel[]; value: string | null; onChange: (id: string | null) => void }) {
  if (channels.length < 2) return null
  return (
    <div role="group" aria-label="Show posts for one account" className="-my-1 -ml-1.5 flex min-w-0 gap-0.5 py-1 [scrollbar-width:none] max-md:overflow-x-auto md:flex-wrap">
      {channels.map((channel) => {
        const picked = channel.id === value
        return (
          <button
            key={channel.id}
            type="button"
            aria-pressed={picked}
            aria-label={`${channel.handle} on ${PLATFORMS[channel.platform].name}`}
            onClick={() => onChange(picked ? null : channel.id)}
            className={clsx(
              'type-narrow flex h-7 shrink-0 items-center gap-1.5 rounded-control border px-1.5 text-sm font-semibold focus-visible:-outline-offset-1 pointer-coarse:h-10',
              picked ? 'border-ink bg-surface' : 'border-transparent hover:bg-ink/8',
              value !== null && !picked && 'text-muted',
            )}
          >
            <PlatformMark platform={channel.platform} size={13} />
            {channel.handle}
            {picked ? <X size={13} aria-hidden /> : null}
          </button>
        )
      })}
    </div>
  )
}
