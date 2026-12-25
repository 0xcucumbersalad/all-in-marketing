import { z } from 'zod'
import { bearer, callThreads, requestLongLivedToken, THREADS_GRAPH } from '../platforms/threads-api'
import type { OAuthProvider } from '../platforms/types'

// https://developers.facebook.com/documentation/threads/get-started/get-access-tokens-and-permissions

const SCOPES = ['threads_basic', 'threads_content_publish']

// `user_id` is left out on purpose: it is a JSON number too large for JavaScript,
// so its last digits would be wrong. The profile has it as a string.
const shortLivedToken = z.object({ access_token: z.string().min(1) })

const profile = z.object({
  id: z.string().min(1),
  username: z.string().min(1),
  name: z.string().optional(),
  threads_profile_picture_url: z.string().optional(),
})

export const threadsProvider: OAuthProvider = {
  id: 'threads',
  isConfigured: (env) => Boolean(env.THREADS_APP_ID && env.THREADS_APP_SECRET),

  // Threads documents no PKCE, so the code challenge is not sent. `state` and the app secret protect the exchange.
  authorizeUrl({ env, state, redirectUri }) {
    const params = new URLSearchParams({
      client_id: env.THREADS_APP_ID,
      redirect_uri: redirectUri,
      scope: SCOPES.join(','),
      response_type: 'code',
      state,
    })
    return `https://threads.com/oauth/authorize?${params}`
  },

  async exchange({ env, fetch, code, redirectUri }) {
    const form = new FormData()
    form.set('client_id', env.THREADS_APP_ID)
    form.set('client_secret', env.THREADS_APP_SECRET)
    form.set('grant_type', 'authorization_code')
    form.set('redirect_uri', redirectUri)
    // Threads adds `#_` to the end of the address it returns to. It is not part of the code.
    form.set('code', code.replace(/#_$/, ''))
    const short = await callThreads(fetch, `${THREADS_GRAPH}/oauth/access_token`, { method: 'POST', body: form }, shortLivedToken)

    const { credentials, tokenExpiresAt } = await requestLongLivedToken(fetch, 'access_token', {
      grant_type: 'th_exchange_token',
      client_secret: env.THREADS_APP_SECRET,
      access_token: short.access_token,
    })

    const me = await callThreads(
      fetch,
      `${THREADS_GRAPH}/v1.0/me?fields=id,username,name,threads_profile_picture_url`,
      { headers: bearer(credentials.accessToken) },
      profile,
    )
    return [
      {
        kind: 'channel',
        platform: 'threads',
        externalId: me.id,
        handle: me.username,
        displayName: me.name || me.username,
        avatarUrl: me.threads_profile_picture_url || null,
        credentials,
        tokenExpiresAt,
      },
    ]
  },
}
