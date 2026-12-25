import type { QueryClient } from '@tanstack/react-query'
import type { Post } from '@shared/contract'
import { keys } from '@/lib/api'

/** Refetches every list that could show a post. Single posts are left alone: the open one is already on screen. */
export function forgetLists(queryClient: QueryClient) {
  void queryClient.invalidateQueries({ queryKey: keys.posts(), predicate: ({ queryKey }) => queryKey[1] !== 'one' })
  void queryClient.invalidateQueries({ queryKey: keys.media() })
}

export function rememberPost(queryClient: QueryClient, post: Post) {
  queryClient.setQueryData(keys.post(post.id), post)
  forgetLists(queryClient)
}
