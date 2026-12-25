import clsx from 'clsx'
import { siBluesky, siFacebook, siInstagram, siThreads, siX } from 'simple-icons'
import type { Channel } from '@shared/contract'
import { PLATFORMS, type PlatformId } from '@shared/platforms'
import { Tag } from './ui/feedback'

const icons = { x: siX, bluesky: siBluesky, facebook: siFacebook, instagram: siInstagram, threads: siThreads }

/** The platform's own mark in its own colour. The only place brand colours appear. */
export function PlatformMark({ platform, size = 14, className }: { platform: PlatformId; size?: number; className?: string }) {
  const icon = icons[platform]
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} role="img" aria-label={PLATFORMS[platform].name} fill={`#${icon.hex}`} className={clsx('shrink-0', className)}>
      <path d={icon.path} />
    </svg>
  )
}

type ChannelLike = Pick<Channel, 'platform' | 'handle' | 'displayName' | 'avatarUrl' | 'isDemo'>

export function ChannelAvatar({ channel, size = 28 }: { channel: ChannelLike; size?: number }) {
  return (
    <span className="relative inline-flex shrink-0" style={{ width: size, height: size }}>
      {channel.avatarUrl ? (
        <img src={channel.avatarUrl} alt="" referrerPolicy="no-referrer" className="size-full rounded-full bg-sunken object-cover" />
      ) : (
        <span aria-hidden className="flex size-full items-center justify-center rounded-full bg-ink font-semibold text-white" style={{ fontSize: size * 0.42 }}>
          {channel.displayName.trim().charAt(0).toUpperCase()}
        </span>
      )}
      <span className="absolute -right-1 -bottom-1 flex rounded-slab bg-surface p-0.5">
        <PlatformMark platform={channel.platform} size={Math.max(10, Math.round(size * 0.4))} />
      </span>
    </span>
  )
}

/** Avatar, name and handle on two lines. */
export function ChannelLabel({ channel, size = 28 }: { channel: ChannelLike; size?: number }) {
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      <ChannelAvatar channel={channel} size={size} />
      <span className="flex min-w-0 flex-col text-left leading-tight">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-semibold">{channel.displayName}</span>
          {channel.isDemo ? <DemoTag /> : null}
        </span>
        <span className="truncate text-sm text-muted">{channel.handle}</span>
      </span>
    </span>
  )
}

export const DemoTag = () => <Tag>Demo</Tag>
