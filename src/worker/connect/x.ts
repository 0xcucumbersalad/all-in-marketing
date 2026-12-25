import { z } from 'zod'
import { PlatformError } from '../platforms/errors'
import type { OAuthProvider } from '../platforms/types'
import { requestTokens, requestX, type XCredentials } from '../platforms/x-api'

// https://docs.x.com/fundamentals/authentication/oauth-2-0/authorization-code
const AUTHORIZE_URL = 'https://x.com/i/oauth2/authorize'
/** Posting needs the first three together. `offline.access` is what makes X return a refresh token. */
const SCOPES = ['tweet.read', 'tweet.write', 'users.read', 'media', 'offline.access']

const profileSchema = z.object({
  data: z.object({
    id: z.string().min(1),
    name: z.string(),
    username: z.string().min(1),
    profile_image_url: z.string().optional(),
  }),
})

export const xProvider: OAuthProvider = {
  id: 'x',
  isConfigured: (env) => Boolean(env.X_CLIENT_ID && env.X_CLIENT_SECRET),

  authorizeUrl({ env, state, codeChallenge, redirectUri }) {
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: env.X_CLIENT_ID,
      redirect_uri: redirectUri,
      scope: SCOPES.join(' '),
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    })
    // X documents %20 between scopes, not the `+` that forms use.
    return `${AUTHORIZE_URL}?${query.toString().replaceAll('+', '%20')}`
  },

  async exchange({ env, fetch, code, codeVerifier, redirectUri }) {
    const { accessToken, refreshToken, tokenExpiresAt } = await requestTokens(
      env,
      fetch,
      { grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: codeVerifier },
      'X did not complete the sign-in. It allows 30 seconds after you approve. Connect the account again.',
    )
    if (!refreshToken) {
      throw new PlatformError('auth', 'X gave access for two hours only. Connect the account again and approve staying connected.')
    }

    const { data: profile } = await requestX({
      fetch,
      accessToken,
      method: 'GET',
      path: '/2/users/me?user.fields=profile_image_url',
      schema: profileSchema,
      step: 'account',
    })
    return [
      {
        kind: 'channel',
        platform: 'x',
        externalId: profile.id,
        handle: `@${profile.username}`,
        displayName: profile.name || profile.username,
        // `_normal` is 48 pixels wide, too small for a sharp avatar.
        avatarUrl: profile.profile_image_url?.replace(/_normal(\.\w+)$/, '_bigger$1') ?? null,
        credentials: { accessToken, refreshToken } satisfies XCredentials,
        tokenExpiresAt,
      },
    ]
  },
}
