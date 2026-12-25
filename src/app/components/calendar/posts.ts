import type { Channel, Post, PostStatus, PostTarget } from '@shared/contract'
import { PLATFORMS, PLATFORM_IDS, type PlatformId } from '@shared/platforms'
import type { Tone } from '@/components/ui/feedback'
import { postLabel, postTone } from '@/lib/status'
import { dayTimeInSentence } from './dates'

export type ChannelMap = ReadonlyMap<string, Channel>

const withStatus = (post: Post, status: PostTarget['status']) => post.targets.filter((target) => target.status === status)

/** A failure outranks a check: it is certain that something did not go out. */
export function toneOf(post: Post): Tone {
  if (post.status === 'attention' && withStatus(post, 'failed').length === 0) return 'check'
  return postTone[post.status]
}

export function platformsOf(post: Post, channels: ChannelMap): PlatformId[] {
  const used = new Set(post.targets.map((target) => channels.get(target.channelId)?.platform))
  return PLATFORM_IDS.filter((platform) => used.has(platform))
}

function whichOf(targets: PostTarget[], channels: ChannelMap): string {
  const channel = channels.get(targets[0]?.channelId ?? '')
  return targets.length === 1 && channel ? PLATFORMS[channel.platform].name : `${targets.length} accounts`
}

/** What a slab says besides its colour, for the states that need someone to look. */
export function noteOf(post: Post, channels: ChannelMap): string | null {
  if (post.status === 'publishing') return 'Publishing'
  if (post.status !== 'attention') return null
  const failed = withStatus(post, 'failed')
  if (failed.length > 0) return `Failed on ${whichOf(failed, channels)}`
  return `Check ${whichOf(withStatus(post, 'unknown'), channels)}`
}

/** State in one or two words, for a title or a screen reader. */
export const stateOf = (post: Post) => (toneOf(post) === 'check' ? 'Check this' : toneOf(post) === 'failed' ? 'Failed' : postLabel[post.status])

export const excerpt = (post: Post, length = 140) => {
  const text = post.body.replace(/\s+/g, ' ').trim()
  if (!text) return post.media.length ? 'No text, only media' : 'No text yet'
  return text.length > length ? `${text.slice(0, length).trimEnd()}…` : text
}

/** All of a slab in words, as its accessible name. */
export function describePost(post: Post, channels: ChannelMap): string {
  const names = platformsOf(post, channels).map((platform) => PLATFORMS[platform].name)
  const where = names.length ? `, to ${names.join(', ')}` : ', no accounts picked'
  const when = post.scheduledAt === null ? '' : `, ${dayTimeInSentence(post.scheduledAt)}`
  return `${stateOf(post)}${when}${where}. ${excerpt(post)}`
}

export const goesTo = (post: Post, channelId: string | null) => channelId === null || post.targets.some((target) => target.channelId === channelId)

// ------------------------------------------------------------------- lists

export interface PostsQuery {
  from?: number
  to?: number
  status?: PostStatus
}

export function matchesQuery(post: Post, { from, to, status }: PostsQuery): boolean {
  if (status !== undefined && post.status !== status) return false
  if (from !== undefined && (post.scheduledAt === null || post.scheduledAt < from)) return false
  return to === undefined || (post.scheduledAt !== null && post.scheduledAt < to)
}

/** The list as the server would return it once post `id` has become `post`, or is gone when null. */
export function placeInList(list: Post[], query: PostsQuery, id: string, post: Post | null): Post[] {
  const rest = list.filter((item) => item.id !== id)
  if (!post || !matchesQuery(post, query)) return rest.length === list.length ? list : rest
  const byTime = query.from !== undefined
  return [...rest, post].sort((a, b) => (byTime ? (a.scheduledAt ?? 0) - (b.scheduledAt ?? 0) : b.updatedAt - a.updatedAt))
}

/** How long until the calendar should ask again: often while something goes out, and right after the next post is due. */
export function pollDelay(posts: Post[], now: number): number {
  const waiting = posts.filter((post) => post.status === 'scheduled' && post.scheduledAt !== null)
  const dueLately = waiting.some((post) => post.scheduledAt! <= now && post.scheduledAt! > now - 5 * 60_000)
  if (dueLately || posts.some((post) => post.status === 'publishing')) return 10_000
  const next = Math.min(...waiting.map((post) => post.scheduledAt!).filter((at) => at > now))
  return Math.min(60_000, Math.max(3_000, next - now + 3_000))
}
