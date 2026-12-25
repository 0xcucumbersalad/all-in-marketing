import type { OAuthProvider } from '../platforms/types'

export const metaProvider: OAuthProvider = {
  id: 'meta',
  isConfigured: (env) => Boolean(env.META_APP_ID && env.META_APP_SECRET),
  authorizeUrl() {
    throw new Error('Not built yet.')
  },
  async exchange() {
    throw new Error('Not built yet.')
  },
}
