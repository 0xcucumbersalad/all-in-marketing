import type { Channel, Media, Post, PostTarget, SavePostInput, TargetOptions } from '@shared/contract'
import { type Issue, PLATFORM_IDS, PLATFORMS, type PlatformId } from '@shared/platforms'
import { validateTarget } from '@shared/validate'

export type DraftTarget = Pick<PostTarget, 'channelId' | 'bodyOverride' | 'options'>

/** The post as it is on screen. */
export interface Draft {
  body: string
  media: Media[]
  targets: DraftTarget[]
  /** Accounts taken off the post. Picking one again brings back its own text and options. */
  shelved: DraftTarget[]
}

export const MAX_MEDIA = 20

export const emptyDraft = (): Draft => ({ body: '', media: [], targets: [], shelved: [] })

export const fromPost = (post: Post): Draft => ({
  body: post.body,
  media: post.media,
  targets: post.targets.map(({ channelId, bodyOverride, options }) => ({ channelId, bodyOverride, options })),
  shelved: [],
})

export const toSaveInput = (draft: Draft): SavePostInput => ({
  body: draft.body,
  mediaIds: draft.media.map((item) => item.id),
  targets: draft.targets.map(({ channelId, bodyOverride, options }) => ({ channelId, bodyOverride, options })),
})

/** Equal for two inputs that would store the same post, whatever order their accounts are in. */
export function fingerprint(input: SavePostInput): string {
  const targets = input.targets
    .map(({ channelId, bodyOverride, options }) => [channelId, bodyOverride, options.instagramShareReelToFeed, options.threadsReplyControl, options.blueskyLanguage])
    .sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1))
  return JSON.stringify([input.body, input.mediaIds, targets])
}

/** Whether there is anything worth keeping. Picked accounts alone are not. */
export const hasContent = (draft: Draft) =>
  draft.media.length > 0 || draft.body.trim() !== '' || [...draft.targets, ...draft.shelved].some((target) => target.bodyOverride?.trim())

export const textFor = (draft: Draft, target: DraftTarget) => target.bodyOverride ?? draft.body

// ----------------------------------------------------------------- changes

export function defaultOptions(platform: PlatformId, language: string): TargetOptions {
  if (platform === 'bluesky') return { blueskyLanguage: language }
  if (platform === 'threads') return { threadsReplyControl: 'everyone' }
  if (platform === 'instagram') return { instagramShareReelToFeed: true }
  return {}
}

export function pick(draft: Draft, channels: Pick<Channel, 'id' | 'platform'>[], language: string): Draft {
  const added = channels.filter((channel) => !draft.targets.some((target) => target.channelId === channel.id))
  if (added.length === 0) return draft
  const ids = new Set(added.map((channel) => channel.id))
  return {
    ...draft,
    targets: draft.targets.concat(
      added.map(
        (channel) =>
          draft.shelved.find((target) => target.channelId === channel.id) ?? {
            channelId: channel.id,
            bodyOverride: null,
            options: defaultOptions(channel.platform, language),
          },
      ),
    ),
    shelved: draft.shelved.filter((target) => !ids.has(target.channelId)),
  }
}

export function unpick(draft: Draft, channelIds: string[]): Draft {
  const removed = draft.targets.filter((target) => channelIds.includes(target.channelId))
  if (removed.length === 0) return draft
  return {
    ...draft,
    targets: draft.targets.filter((target) => !channelIds.includes(target.channelId)),
    shelved: draft.shelved.concat(removed),
  }
}

export const changeTarget = (draft: Draft, channelId: string, change: Partial<Omit<DraftTarget, 'channelId'>>): Draft => ({
  ...draft,
  targets: draft.targets.map((target) => (target.channelId === channelId ? { ...target, ...change } : target)),
})

export function moveMedia(media: Media[], from: number, to: number): Media[] {
  const item = media[from]
  if (!item || from === to || to < 0 || to >= media.length) return media
  const next = media.toSpliced(from, 1)
  next.splice(to, 0, item)
  return next
}

// ------------------------------------------------------------------ checks

/** Problems per picked account, keyed by channel id. */
export function checkTargets(draft: Draft, channels: Channel[]): Map<string, Issue[]> {
  const byId = new Map(channels.map((channel) => [channel.id, channel]))
  return new Map(draft.targets.map((target) => [target.channelId, checkTarget(draft, target, byId.get(target.channelId))]))
}

function checkTarget(draft: Draft, target: DraftTarget, channel: Channel | undefined): Issue[] {
  if (!channel) return [{ level: 'error', message: 'This account is no longer connected. Take it off the post, or connect it again.' }]
  const connection: Issue[] =
    channel.status === 'active' ? [] : [{ level: 'error', message: 'Needs reconnecting before it can publish.' }]
  // An untouched post is not wrong yet. `blockers` says what is missing when it matters.
  if (!hasContent(draft)) return connection
  return connection.concat(
    validateTarget({ platform: channel.platform, text: textFor(draft, target), media: draft.media, options: target.options }),
  )
}

export interface Blocker {
  message: string
  /** What to look at: the shared text, the list of accounts, the media, or one account. */
  part: 'text' | 'accounts' | 'media' | { channelId: string }
}

/** Everything that stops this post from being scheduled, in the order to fix it. */
export function blockers(draft: Draft, checks: Map<string, Issue[]>, uploads: { active: number; failed: number }): Blocker[] {
  const list: Blocker[] = []
  if (!hasContent(draft)) list.push({ part: 'text', message: 'Write something or add media.' })
  if (draft.targets.length === 0) list.push({ part: 'accounts', message: 'Pick at least one account.' })
  if (uploads.active > 0) list.push({ part: 'media', message: `Wait for ${uploads.active === 1 ? 'the file' : `${uploads.active} files`} to finish uploading.` })
  if (uploads.failed > 0) list.push({ part: 'media', message: `${uploads.failed === 1 ? 'A file' : `${uploads.failed} files`} did not upload. Try again or remove ${uploads.failed === 1 ? 'it' : 'them'}.` })
  for (const [channelId, issues] of checks) {
    for (const { level, message } of issues) if (level === 'error') list.push({ part: { channelId }, message })
  }
  return list
}

// ---------------------------------------------------------------- accounts

export interface ChannelGroup {
  /** The heading. Null when no accounts share a name, so there is nothing to tell apart. */
  name: string | null
  /** Whether `name` is what every account in it is called. */
  sameName: boolean
  channels: Channel[]
}

export const inOrder = (channels: Channel[]) => groupChannels(channels).flatMap((group) => group.channels)

/** Accounts that share a name (one business on several platforms) go together, then the rest. */
export function groupChannels(channels: Channel[]): ChannelGroup[] {
  const sorted = channels.toSorted((a, b) => PLATFORM_IDS.indexOf(a.platform) - PLATFORM_IDS.indexOf(b.platform))
  const byName = Map.groupBy(sorted, (channel) => channel.displayName.trim().toLowerCase())
  const shared = [...byName.values()].filter((list) => list.length > 1)
  const single = [...byName.values()].filter((list) => list.length === 1).flat()
  const groups: ChannelGroup[] = shared.map((list) => ({ name: list[0]!.displayName.trim(), sameName: true, channels: list }))
  if (single.length > 0) groups.push({ name: groups.length > 0 ? 'Other accounts' : null, sameName: false, channels: single })
  return groups
}

// -------------------------------------------------------------------- cost

const dollars = new Intl.NumberFormat('en', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 3 })
export const formatUsd = (amount: number) => dollars.format(amount)

export interface Cost {
  usd: number
  /** Set when a link changes the price: what this same post costs the other way round. */
  link: { included: boolean; otherwise: number } | null
}

export function costOf(platform: PlatformId, text: string): Cost | null {
  const { costUsd } = PLATFORMS[platform]
  if (!costUsd) return null
  const plain = costUsd({ text: '' })
  const linked = costUsd({ text: 'https://example.com' })
  const usd = costUsd({ text })
  // By the price itself, because platforms do not agree on what counts as a link.
  const included = usd === linked
  return { usd, link: linked === plain ? null : { included, otherwise: included ? plain : linked } }
}

/** What the real accounts on this post will be charged in total. Demo accounts are free. */
export function totalCost(draft: Draft, channels: Channel[]): number {
  return draft.targets.reduce((sum, target) => {
    const channel = channels.find((item) => item.id === target.channelId)
    return channel && !channel.isDemo ? sum + (costOf(channel.platform, textFor(draft, target))?.usd ?? 0) : sum
  }, 0)
}
