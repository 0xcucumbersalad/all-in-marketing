import { getAdapter } from '../platforms'
import type { Fetcher, PlatformAdapter } from '../platforms/types'

/** What the engine reaches the outside world through. Tests pass their own. */
export interface PublishDeps {
  fetch: Fetcher
  adapterFor: typeof getAdapter
}

export const liveDeps: PublishDeps = {
  // Wrapped, because the runtime refuses `fetch` when it is called as a method of another object.
  fetch: (input, init) => fetch(input, init),
  adapterFor: getAdapter,
}

/** Whether a job that stopped with this saved state may have made the post public. When nobody can say, yes. */
export const mayHaveSent = (adapter: Pick<PlatformAdapter, 'mayHaveSent'> | undefined, state: Record<string, unknown> | null): boolean =>
  state !== null && (adapter?.mayHaveSent?.(state) ?? true)
