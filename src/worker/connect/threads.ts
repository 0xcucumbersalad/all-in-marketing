import type { OAuthProvider } from '../platforms/types'

export const threadsProvider: OAuthProvider = {
  id: 'threads',
  isConfigured: (env) => Boolean(env.THREADS_APP_ID && env.THREADS_APP_SECRET),
  authorizeUrl() {
    throw new Error('Not built yet.')
  },
  async exchange() {
    throw new Error('Not built yet.')
  },
}
