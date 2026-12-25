import type { OAuthProvider } from '../platforms/types'

export const xProvider: OAuthProvider = {
  id: 'x',
  isConfigured: (env) => Boolean(env.X_CLIENT_ID && env.X_CLIENT_SECRET),
  authorizeUrl() {
    throw new Error('Not built yet.')
  },
  async exchange() {
    throw new Error('Not built yet.')
  },
}
