import { getAdapter } from '../platforms'
import type { Fetcher } from '../platforms/types'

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
