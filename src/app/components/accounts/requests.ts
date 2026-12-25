import type { ApiError } from '@shared/contract'
import { RequestError } from '@/lib/api'

// Two calls that lib/api.ts does not have yet.

async function remove(path: string): Promise<void> {
  const response = await fetch(`/api${path}`, { method: 'DELETE' }).catch(() => {
    throw new RequestError(0, 'offline', 'Could not reach the server. Check your connection and try again.')
  })
  if (response.ok) return
  const { error } = ((await response.json().catch(() => null)) ?? {}) as Partial<ApiError>
  throw new RequestError(response.status, error?.code ?? 'unknown', error?.message ?? `The server answered with an error (${response.status}).`)
}

/** Without `force` this is refused as `has_scheduled` while posts are booked on the account. */
export const disconnectChannel = (id: string, force = false) => remove(`/channels/${id}${force ? '?force=1' : ''}`)

/** Throws away what a sign-in found, tokens included. */
export const discardSignIn = (sessionId: string) => remove(`/connect/pending/${sessionId}`)
