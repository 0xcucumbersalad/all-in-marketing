import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import type { ActivityItem } from '@shared/contract'
import { api, keys, messageOf, RequestError } from '@/lib/api'

export const VIEWS = ['all', 'attention', 'in_flight', 'published'] as const
export type View = (typeof VIEWS)[number]

/** The log, newest change first, growing as older pages are loaded. */
export function useActivityLog(view: View, channelId: string | undefined) {
  const query = useInfiniteQuery({
    queryKey: keys.activity({ view, channelId }),
    queryFn: ({ pageParam }) => api.activity({ view, channelId, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    refetchInterval: ({ state }) => (state.data?.pages[0]?.counts.inFlight ? 5_000 : 30_000),
  })
  // A row that changed between two page loads can be on both. The first is newer.
  const items = new Map<string, ActivityItem>()
  for (const item of query.data?.pages.flatMap((page) => page.items) ?? []) {
    if (!items.has(item.target.id)) items.set(item.target.id, item)
  }
  return { ...query, items: [...items.values()], counts: query.data?.pages[0]?.counts }
}

export type TargetAction =
  | { kind: 'retry' }
  /** `null` goes back to the post's shared text. */
  | { kind: 'fix'; bodyOverride: string | null }
  | { kind: 'found'; url: string | undefined }
  | { kind: 'not_found' }
  | { kind: 'resend' }

const done: Record<TargetAction['kind'], string> = {
  retry: 'Trying again',
  fix: 'Text saved, trying again',
  found: 'Marked as published',
  not_found: 'Marked as not published',
  resend: 'Sending again',
}

async function perform(id: string, action: TargetAction): Promise<void> {
  switch (action.kind) {
    case 'retry':
      await api.retryTarget(id)
      return
    case 'fix':
      await api.retryTarget(id, { bodyOverride: action.bodyOverride })
      return
    case 'found':
      await api.resolveTarget(id, { outcome: 'published', url: action.url })
      return
    case 'not_found':
      await api.resolveTarget(id, { outcome: 'not_published' })
      return
    case 'resend':
      await api.resolveTarget(id, { outcome: 'not_published' })
      await api.retryTarget(id)
  }
}

export const rowId = (targetId: string) => `target-${targetId}`

/** The pressed button may be gone once the row has changed, so keep the keyboard near where it was. */
function keepFocus(targetId: string) {
  requestAnimationFrame(() => {
    if (document.activeElement && document.activeElement !== document.body) return
    const next = document.getElementById(rowId(targetId)) ?? document.getElementById('activity-log')
    next?.focus({ preventScroll: true })
  })
}

export function useTargetAction(targetId: string) {
  const queryClient = useQueryClient()
  const mutationKey = ['target-action', targetId]
  const mutation = useMutation({
    mutationKey,
    mutationFn: (action: TargetAction) => perform(targetId, action),
    onSuccess: (_, action) => {
      toast.success(done[action.kind])
    },
    onError: (error) => {
      // 409: it was settled elsewhere, and this row is about to change under the message.
      if (error instanceof RequestError && error.status === 409) toast.error(messageOf(error))
    },
    // Waiting for the new state keeps the buttons blocked until the old state is off the screen.
    onSettled: async () => {
      await Promise.all([queryClient.invalidateQueries({ queryKey: keys.activity() }), queryClient.invalidateQueries({ queryKey: keys.posts() })])
      keepFocus(targetId)
    },
  })
  return {
    /** Ignored while an earlier press is still being handled, including one that has not rendered yet. */
    run: (action: TargetAction) => {
      if (queryClient.isMutating({ mutationKey }) === 0) mutation.mutate(action)
    },
    clearError: mutation.reset,
    busy: mutation.isPending ? mutation.variables.kind : null,
    error: mutation.error instanceof RequestError && mutation.error.status === 409 ? null : mutation.error,
  }
}
