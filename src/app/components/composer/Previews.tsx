import clsx from 'clsx'
import { Bookmark, ChartNoAxesColumn, Ellipsis, Globe, Heart, type LucideIcon, MessageCircle, Repeat2, Send, Share, ThumbsUp } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import type { Channel, Media, TargetOptions } from '@shared/contract'
import { PLATFORMS, type PlatformId } from '@shared/platforms'
import { PlatformMark } from '@/components/platform'
import { type Draft, inOrder, textFor } from './draft'
import { BlueskyMedia, FacebookMedia, InstagramMedia, ThreadsMedia, XMedia } from './PreviewMedia'
import { fitsUntil, shortenLink, splitText, truncateAt } from './text'

interface CardProps {
  channel: Channel
  text: string
  media: Media[]
  options: TargetOptions
}

const cards: Record<PlatformId, (props: CardProps) => ReactNode> = {
  x: XCard,
  bluesky: BlueskyCard,
  facebook: FacebookCard,
  instagram: InstagramCard,
  threads: ThreadsCard,
}

export const previewId = (channelId: string) => `preview-${channelId}`

/** One preview per picked account. Two columns where there is room, keeping their places as they grow. */
export function Previews({ channels, draft }: { channels: Channel[]; draft: Draft }) {
  const shown = inOrder(channels).flatMap((channel) => {
    const target = draft.targets.find((item) => item.channelId === channel.id)
    return target ? [{ channel, target }] : []
  })
  const column = (remainder: number) => (
    <div className="contents xl:flex xl:min-w-0 xl:flex-1 xl:flex-col xl:gap-5">
      {shown.map(({ channel, target }, index) => {
        if (index % 2 !== remainder) return null
        const Card = cards[channel.platform]
        const { name } = PLATFORMS[channel.platform]
        return (
          <figure key={channel.id} id={previewId(channel.id)} aria-label={`Preview for ${name}, ${channel.handle}`} style={{ order: index }} className="min-w-0 scroll-mt-4">
            <figcaption className="flex items-center gap-1.5 pb-1.5 text-sm">
              <PlatformMark platform={channel.platform} size={12} />
              <span className="font-semibold">{name}</span>
              <span className="truncate text-muted">{channel.handle}</span>
            </figcaption>
            <div className="overflow-hidden border border-line bg-surface">
              <Card channel={channel} text={textFor(draft, target)} media={draft.media} options={target.options} />
            </div>
          </figure>
        )
      })}
    </div>
  )
  return (
    <div className="p-4 sm:p-5">
      <h2 className="font-semibold">Previews</h2>
      {shown.length === 0 ? (
        <p className="pt-1 text-muted">Pick an account to see how the post will look there.</p>
      ) : (
        <>
          <p className="pt-0.5 pb-4 text-sm text-muted">Drawn here to show layout and crops. Small details differ in the apps, and link cards are not shown.</p>
          <div className="mx-auto flex max-w-112 flex-col gap-5 xl:max-w-none xl:flex-row xl:items-start">
            {column(0)}
            {column(1)}
          </div>
        </>
      )}
    </div>
  )
}

// ------------------------------------------------------------------- parts

function Avatar({ channel, size = 38 }: { channel: Channel; size?: number }) {
  return channel.avatarUrl ? (
    <img src={channel.avatarUrl} alt="" referrerPolicy="no-referrer" className="shrink-0 rounded-full bg-sunken object-cover" style={{ width: size, height: size }} />
  ) : (
    <span aria-hidden className="flex shrink-0 items-center justify-center rounded-full bg-ink font-semibold text-white" style={{ width: size, height: size, fontSize: size * 0.42 }}>
      {channel.displayName.trim().charAt(0).toUpperCase()}
    </span>
  )
}

/** The text with links, hashtags and mentions coloured, and anything past the limit marked. */
function Lettering({ text, platform, plainLinks, className }: { text: string; platform: PlatformId; plainLinks?: boolean; className?: string }) {
  const fits = fitsUntil(platform, text)
  const fitting = splitText(text.slice(0, fits))
  return (
    <span className={clsx('whitespace-pre-wrap wrap-anywhere', className)}>
      {fitting.map(({ kind, value, start }) =>
        kind === 'plain' || (kind === 'link' && plainLinks) ? value : (
          <span key={start} className="text-pine">
            {kind === 'link' && platform === 'x' ? shortenLink(value) : value}
          </span>
        ),
      )}
      {fits < text.length ? <mark className="bg-brick-wash text-brick-deep line-through">{text.slice(fits)}</mark> : null}
    </span>
  )
}

function Folded({ text, platform, limit, more, plainLinks }: { text: string; platform: PlatformId; limit: { chars: number; lines: number }; more: string; plainLinks?: boolean }) {
  const [open, setOpen] = useState(false)
  const short = open ? null : truncateAt(text, limit)
  return (
    <>
      <Lettering text={short ?? text} platform={platform} plainLinks={plainLinks} />
      {short === null ? null : (
        <>
          {'… '}
          <button type="button" onClick={() => setOpen(true)} className="text-muted hover:underline">
            {more}
          </button>
        </>
      )}
    </>
  )
}

/** The buttons under a post, as a drawing: they do nothing and are hidden from screen readers. */
function Actions({ icons, spread }: { icons: LucideIcon[]; spread?: boolean }) {
  return (
    <span aria-hidden className={clsx('flex items-center pt-2.5 text-muted', spread ? 'justify-between pr-2' : 'gap-4')}>
      {icons.map((Icon, index) => (
        <Icon key={index} size={spread ? 15 : 18} strokeWidth={1.75} />
      ))}
    </span>
  )
}

const Empty = () => <span className="text-muted">Your text goes here.</span>

// ------------------------------------------------------------------- cards

function XCard({ channel, text, media }: CardProps) {
  return (
    <div className="flex gap-2.5 p-3">
      <Avatar channel={channel} />
      <div className="min-w-0 flex-1">
        <NameLine name={channel.displayName} handle={channel.handle} />
        <p>{text || media.length > 0 ? <Lettering text={text} platform="x" /> : <Empty />}</p>
        {media.length > 0 ? (
          <div className="pt-2.5">
            <XMedia media={media} />
          </div>
        ) : null}
        <Actions spread icons={[MessageCircle, Repeat2, Heart, ChartNoAxesColumn, Bookmark, Share]} />
      </div>
    </div>
  )
}

function BlueskyCard({ channel, text, media }: CardProps) {
  return (
    <div className="flex gap-2.5 p-3">
      <Avatar channel={channel} />
      <div className="min-w-0 flex-1">
        <NameLine name={channel.displayName} handle={channel.handle} />
        <p>{text || media.length > 0 ? <Lettering text={text} platform="bluesky" /> : <Empty />}</p>
        {media.length > 0 ? (
          <div className="pt-2">
            <BlueskyMedia media={media} />
          </div>
        ) : null}
        <Actions spread icons={[MessageCircle, Repeat2, Heart, Bookmark, Share, Ellipsis]} />
      </div>
    </div>
  )
}

function NameLine({ name, handle }: { name: string; handle: string }) {
  return (
    <p className="flex min-w-0 items-center gap-1.5">
      <span className="max-w-[60%] shrink-0 truncate font-semibold">{name}</span>
      <span className="truncate text-muted">{handle}</span>
      <span className="ml-auto shrink-0 text-muted">now</span>
    </p>
  )
}

const replyNotes = { everyone: null, accounts_you_follow: 'Accounts you follow can reply', mentioned_only: 'Only people you mention can reply' }

function ThreadsCard({ channel, text, media, options }: CardProps) {
  const note = replyNotes[options.threadsReplyControl ?? 'everyone']
  return (
    <div className="flex gap-2.5 p-3">
      <Avatar channel={channel} />
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1.5">
          <span className="truncate font-semibold">{channel.handle.replace(/^@/, '')}</span>
          <span className="shrink-0 text-muted">now</span>
          <Ellipsis size={16} aria-hidden className="ml-auto shrink-0 text-muted" />
        </p>
        <p>{text || media.length > 0 ? <Lettering text={text} platform="threads" /> : <Empty />}</p>
        {media.length > 0 ? (
          <div className="pt-2">
            <ThreadsMedia media={media} />
          </div>
        ) : null}
        <Actions icons={[Heart, MessageCircle, Repeat2, Send]} />
        {note ? <p className="pt-2 text-sm text-muted">{note}</p> : null}
      </div>
    </div>
  )
}

function FacebookCard({ channel, text, media }: CardProps) {
  // Facebook sets short posts without media in large type.
  const large = media.length === 0 && text.length > 0 && text.length <= 85 && !text.includes('\n')
  return (
    <div>
      <div className="flex items-center gap-2.5 px-3 pt-3">
        <Avatar channel={channel} />
        <div className="min-w-0 flex-1 leading-tight">
          <p className="truncate font-semibold">{channel.displayName}</p>
          <p className="flex items-center gap-1 text-sm text-muted">
            Just now
            <Globe size={12} aria-label="Public" />
          </p>
        </div>
        <Ellipsis size={18} aria-hidden className="text-muted" />
      </div>
      {text || media.length === 0 ? (
        <p className={clsx('px-3 py-2.5', large && 'text-xl')}>{text ? <Folded text={text} platform="facebook" limit={{ chars: 477, lines: 5 }} more="See more" /> : <Empty />}</p>
      ) : (
        <div className="h-2.5" />
      )}
      <FacebookMedia media={media} />
      <div aria-hidden className="mx-3 flex justify-around border-t border-line py-2 text-sm font-semibold text-muted">
        {([['Like', ThumbsUp], ['Comment', MessageCircle], ['Share', Share]] as const).map(([label, Icon]) => (
          <span key={label} className="flex items-center gap-1.5">
            <Icon size={16} strokeWidth={1.75} />
            {label}
          </span>
        ))}
      </div>
    </div>
  )
}

function InstagramCard({ channel, text, media }: CardProps) {
  const name = channel.handle.replace(/^@/, '')
  return (
    <div>
      <div className="flex items-center gap-2.5 px-3 py-2.5">
        <Avatar channel={channel} size={30} />
        <span className="min-w-0 flex-1 truncate font-semibold">{name}</span>
        <Ellipsis size={18} aria-hidden className="text-muted" />
      </div>
      <InstagramMedia media={media} />
      <div className="px-3 pb-3">
        <span aria-hidden className="flex items-center gap-3.5 pt-2.5">
          <Heart size={20} strokeWidth={1.75} />
          <MessageCircle size={20} strokeWidth={1.75} />
          <Send size={20} strokeWidth={1.75} />
          <Bookmark size={20} strokeWidth={1.75} className="ml-auto" />
        </span>
        <p className="pt-2">
          <span className="font-semibold">{name}</span> {text ? <Folded text={text} platform="instagram" limit={{ chars: 125, lines: 2 }} more="more" plainLinks /> : <Empty />}
        </p>
      </div>
    </div>
  )
}
