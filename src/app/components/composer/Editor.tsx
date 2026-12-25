import { useQueryClient } from '@tanstack/react-query'
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import type { Channel, Post } from '@shared/contract'
import { api, messageOf } from '@/lib/api'
import { isEditable } from '@/lib/status'
import { Desk } from './Desk'
import { backups } from './local'
import { rememberPost } from './refresh'
import { SentPost } from './SentPost'
import { conflictOf, createSession, type SessionStart } from './session'

/**
 * Holds one post while it is open. A new post gets its own address on the
 * first save without going through the router, which would build the page again
 * and lose the cursor.
 */
export function Editor({
  start,
  channels,
  suggestedAt,
  banner,
  news,
}: {
  start: () => SessionStart
  channels: Channel[]
  suggestedAt: number | null
  /** Shown above the post. */
  banner?: ReactNode
  /** Said once, when the post opens. */
  news?: string
}) {
  const queryClient = useQueryClient()
  const onScreen = useRef(false)
  const [{ session, key }] = useState(() => {
    const first = start()
    const onSaved = (post: Post, created: boolean) => {
      rememberPost(queryClient, post)
      if (created && onScreen.current) window.history.replaceState(window.history.state, '', `/compose/${post.id}${suggestedAt ? `?at=${suggestedAt}` : ''}`)
    }
    return { key: first.key, session: createSession(first, { api, backups, onSaved }) }
  })
  const state = useSyncExternalStore(session.subscribe, session.getState)

  useEffect(() => {
    if (news) toast(news, { id: 'composer-news' })
  }, [news])

  useEffect(() => {
    onScreen.current = true
    session.resume()
    const release = backups.hold(key)
    const onOnline = () => void session.saveIfAuto().catch(() => {})
    window.addEventListener('online', onOnline)
    return () => {
      onScreen.current = false
      window.removeEventListener('online', onOnline)
      session
        .saveIfAuto()
        .catch((error: unknown) => toast.error(`The post is not saved, but its text is kept in this browser. ${messageOf(error)}`))
        .finally(release)
    }
  }, [session, key])

  if (state.server && !isEditable(state.server.status) && !conflictOf(state.error)) {
    return <SentPost id={state.server.id} channels={channels} />
  }
  return <Desk session={session} state={state} channels={channels} suggestedAt={suggestedAt} banner={banner} />
}
