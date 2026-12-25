import { ExternalLink } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router'
import type { ActivityItem } from '@shared/contract'
import { PLATFORMS } from '@shared/platforms'
import { formatDayTime } from '@/lib/format'

type LogChannel = ActivityItem['channel']

export const platformName = (channel: LogChannel) => PLATFORMS[channel.platform].name

/** "today at 9:00 am", for the middle of a sentence. */
export const inSentence = (at: number) => formatDayTime(at).replace(/^(Today|Tomorrow|Yesterday)/, (day) => day.toLowerCase())

/** Opens the log at one entry that needs a person. */
export const problemLink = (targetId: string) => `/activity?view=attention&target=${encodeURIComponent(targetId)}`

export const linkStyle = 'font-semibold text-pine underline decoration-pine/40 underline-offset-2 hover:decoration-pine'

/** Where a person can see what this account has posted. */
export function accountUrl({ id, externalId, platform, handle, isDemo }: LogChannel): string {
  if (isDemo) return `/demo-feed?channel=${encodeURIComponent(id)}`
  const name = handle.replace(/^@/, '')
  const path = encodeURIComponent(name)
  switch (platform) {
    case 'x':
      return `https://x.com/${path}`
    case 'bluesky':
      return `https://bsky.app/profile/${path}`
    case 'instagram':
      return `https://www.instagram.com/${path}/`
    case 'threads':
      return `https://www.threads.com/@${path}`
    case 'facebook':
      return `https://www.facebook.com/${encodeURIComponent(externalId)}`
  }
}

/** Demo posts live inside the app. */
export const isDemoLink = (href: string) => href.startsWith('/')

/** Everything outside the app opens in a new tab. */
export function LiveLink({ href, className, label, children }: { href: string; className?: string; label?: string; children: ReactNode }) {
  if (isDemoLink(href)) {
    return (
      <Link to={href} className={className} aria-label={label}>
        {children}
      </Link>
    )
  }
  return (
    <a href={href} target="_blank" rel="noreferrer" className={className} aria-label={label && `${label} (opens in a new tab)`}>
      {children}
      <ExternalLink size={14} aria-hidden className="shrink-0" />
    </a>
  )
}
