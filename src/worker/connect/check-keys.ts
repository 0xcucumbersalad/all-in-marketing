import { z } from 'zod'
import type { ConnectProvider } from '../../shared/contract'
import type { KeyPair } from '../lib/settings'
import { callPlatform, PlatformError } from '../platforms/errors'
import { GRAPH_VERSION } from '../platforms/meta-graph'
import { THREADS_GRAPH } from '../platforms/threads-api'
import type { Fetcher } from '../platforms/types'

const refusalSchema = z.object({ error: z.object({ message: z.string(), code: z.number().optional(), is_transient: z.boolean().optional() }) })
/** Meta's own trouble and its limits, which say nothing about the keys. Code 1 is not here: Threads uses it for a wrong id. */
const NOT_ABOUT_KEYS = new Set([2, 4, 17, 32, 341, 613])

/**
 * Asks Meta or Threads for an app token, which takes nothing but the keys.
 * Returns why they were turned down, or null when they work or nobody could
 * say. X documents no such request, so its keys are first tested by connecting.
 *
 * https://developers.facebook.com/docs/facebook-login/guides/access-tokens
 * https://developers.facebook.com/documentation/threads/get-started/app-access-tokens
 */
export async function refusedKeys(provider: ConnectProvider, { id, secret }: KeyPair, fetcher: Fetcher): Promise<string | null> {
  if (provider === 'x') return null
  const params = new URLSearchParams({ client_id: id, client_secret: secret, grant_type: 'client_credentials' })
  const platform = provider === 'meta' ? 'Meta' : 'Threads'
  let response: Response
  try {
    response = await (provider === 'meta'
      ? callPlatform(fetcher, `https://graph.facebook.com/${GRAPH_VERSION}/oauth/access_token`, { method: 'POST', body: params }, { platform, timeoutMs: 10_000 })
      : // Documented only with the keys in the address.
        callPlatform(fetcher, `${THREADS_GRAPH}/oauth/access_token?${params}`, {}, { platform, timeoutMs: 10_000 }))
  } catch (error) {
    if (error instanceof PlatformError) return null
    throw error
  }
  if (response.ok) return null
  const refusal = refusalSchema.safeParse(await response.json().catch(() => null)).data?.error
  if (!refusal || refusal.is_transient || NOT_ABOUT_KEYS.has(refusal.code ?? 0)) return null
  return `${platform} says: ${refusal.message.replaceAll(secret, '[secret]').slice(0, 200)}`
}
