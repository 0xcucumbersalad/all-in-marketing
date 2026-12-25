import { useQueryClient } from '@tanstack/react-query'
import { useRef } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import type { Post } from '@shared/contract'
import { PLATFORMS } from '@shared/platforms'
import { fromPost, totalCost } from '@/components/composer/draft'
import { PublishSummary } from '@/components/PublishSummary'
import { useConfirm } from '@/components/ui/overlay'
import { api, keys, messageOf, RequestError } from '@/lib/api'
import { rescueFocus } from '@/lib/focus'
import { dayTimeInSentence } from './dates'
import { type ChannelMap, excerpt, placeInList, type PostsQuery } from './posts'

/** Everything that can be done to a post from the calendar, with its toasts, undo and rollback. */
export function usePostActions(channels: ChannelMap) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const confirm = useConfirm()
  const sending = useRef(0)

  /** Puts `post` in every cached list it belongs in, or removes it when null. */
  const show = (id: string, post: Post | null) => {
    for (const [key, data] of queryClient.getQueriesData<Post[] | Post>({ queryKey: keys.posts() })) {
      if (Array.isArray(data)) queryClient.setQueryData(key, placeInList(data, (key[1] ?? {}) as PostsQuery, id, post))
    }
  }

  /** Sends a change. With `expected`, shows that at once and goes back if the server refuses. */
  const send = async (post: Post, request: () => Promise<Post | void>, expected?: Post | null): Promise<void> => {
    sending.current++
    try {
      // A refetch already on its way would bring back the old state.
      await queryClient.cancelQueries({ queryKey: keys.posts() })
      if (expected !== undefined) show(post.id, expected)
      show(post.id, (await request()) ?? null)
    } catch (error) {
      if (expected !== undefined) show(post.id, post)
      throw error
    } finally {
      if (--sending.current === 0) {
        void queryClient.invalidateQueries({ queryKey: keys.posts() })
        void queryClient.invalidateQueries({ queryKey: keys.activity() })
      }
    }
  }

  const undoMove = async (before: Post, moved: Post) => {
    try {
      if (before.scheduledAt === null) await send(moved, () => api.unschedulePost(before.id), before)
      else await send(moved, () => api.schedulePost(before.id, before.scheduledAt!), before)
      toast(before.scheduledAt === null ? 'Back in drafts' : `Post moved back to ${dayTimeInSentence(before.scheduledAt)}`)
    } catch (error) {
      toast.error(`Not moved back. ${messageOf(error)}`)
    }
  }

  const sayMoved = (post: Post, at: number, message: string) => {
    const moved: Post = { ...post, status: 'scheduled', scheduledAt: at }
    toast(message, {
      duration: 8_000,
      action: { label: 'Undo', onClick: () => void undoMove(post, moved) },
    })
  }

  /** From a drag: the slab is already where it was dropped, so it is shown there at once. */
  const drop = async (post: Post, at: number) => {
    try {
      await send(post, () => api.schedulePost(post.id, at), { ...post, status: 'scheduled', scheduledAt: at })
      sayMoved(post, at, `Post ${post.status === 'draft' ? 'scheduled for' : 'moved to'} ${dayTimeInSentence(at)}`)
    } catch (error) {
      const notReady = error instanceof RequestError && error.status === 422 && error.code !== 'in_the_past'
      toast.error(`${post.status === 'draft' ? 'Not scheduled' : 'Not moved'}. ${messageOf(error)}`, {
        duration: 10_000,
        action: notReady ? { label: post.status === 'draft' ? 'Open draft' : 'Open post', onClick: () => navigate(`/compose/${post.id}`) } : undefined,
      })
    }
  }

  /** From the form in the details, which stays open and shows the error itself. */
  const schedule = async (post: Post, at: number) => {
    await send(post, () => api.schedulePost(post.id, at))
    sayMoved(post, at, post.status === 'draft' ? `Post scheduled for ${dayTimeInSentence(at)}` : `Time changed. Goes out ${dayTimeInSentence(at)}.`)
    rescueFocus()
  }

  const attempt = async (work: () => Promise<void>) => {
    try {
      await work()
    } catch (error) {
      toast.error(messageOf(error))
    }
    // The post may have left the place it was opened from.
    rescueFocus()
  }

  const unschedule = (post: Post) =>
    attempt(async () => {
      await send(post, () => api.unschedulePost(post.id), { ...post, status: 'draft', scheduledAt: null })
      toast('Taken off the schedule. This post is a draft now.')
    })

  const duplicate = (post: Post) =>
    attempt(async () => {
      const copy = await api.duplicatePost(post.id)
      show(copy.id, copy)
      void queryClient.invalidateQueries({ queryKey: keys.posts() })
      toast('Post duplicated as a draft', { action: { label: 'Open draft', onClick: () => navigate(`/compose/${copy.id}`) } })
    })

  /** Resolves to false when the person changed their mind. */
  const publish = async (post: Post): Promise<boolean> => {
    const count = post.targets.length
    const accounts = count === 1 ? '1 account' : `${count} accounts`
    const names = post.targets.map(({ channelId }) => {
      const channel = channels.get(channelId)
      return channel ? `${PLATFORMS[channel.platform].name} (${channel.handle})` : 'Disconnected account'
    })
    const agreed = await confirm({
      title: `Publish to ${accounts} now?`,
      body: <PublishSummary text={excerpt(post, 90)} names={names} cost={totalCost(fromPost(post), [...channels.values()])} />,
      action: 'Publish now',
    })
    if (!agreed) return false
    await attempt(async () => {
      await send(post, () => api.publishPost(post.id))
      toast(`Publishing to ${accounts}`)
    })
    return true
  }

  const remove = async (post: Post): Promise<boolean> => {
    const agreed = await confirm({
      title: post.status === 'draft' ? 'Delete this draft?' : 'Delete this post?',
      body: `“${excerpt(post, 90)}” ${post.status === 'draft' ? 'is' : 'comes off the schedule and is'} gone for good. Its media stays in the library.`,
      action: post.status === 'draft' ? 'Delete draft' : 'Delete post',
      danger: true,
    })
    if (!agreed) return false
    await attempt(async () => {
      await send(post, () => api.deletePost(post.id), null)
      toast(post.status === 'draft' ? 'Draft deleted' : 'Post deleted')
    })
    return true
  }

  return { drop, schedule, unschedule, duplicate, publish, remove }
}

export type PostActions = ReturnType<typeof usePostActions>
