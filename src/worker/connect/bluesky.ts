import type { ConnectBlueskyInput } from '../../shared/contract'
import type { ConnectedAccount, Fetcher } from '../platforms/types'

/** Signs in with an app password. Throws HttpError with a clear message when Bluesky refuses it. */
export async function connectBluesky(_input: ConnectBlueskyInput, _fetcher: Fetcher): Promise<ConnectedAccount> {
  throw new Error('Not built yet.')
}
