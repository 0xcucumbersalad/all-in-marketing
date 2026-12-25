import { drizzleAdapter } from '@better-auth/drizzle-adapter'
import { betterAuth } from 'better-auth'
import type { Db } from './db'
import { schema } from './db'

/** Built per request: D1 bindings belong to the request that received them. */
export function getAuth(env: Env, db: Db, requestUrl: string, options: { allowSignUp?: boolean } = {}) {
  const { origin, protocol } = new URL(requestUrl)
  return betterAuth({
    appName: 'Runsheet',
    baseURL: origin,
    basePath: '/api/auth',
    secret: env.BETTER_AUTH_SECRET,
    database: drizzleAdapter(db, { provider: 'sqlite', schema }),
    emailAndPassword: {
      enabled: true,
      // The only account is the owner's, created once through /api/setup.
      disableSignUp: !options.allowSignUp,
      minPasswordLength: 10,
    },
    // No cookie cache: signing out has to end a copied session at once, and one read per request is cheap.
    rateLimit: {
      enabled: true,
      // The default in-memory store is per isolate, which stops nobody.
      storage: 'database',
      customRules: { '/sign-in/email': { window: 900, max: 10 } },
    },
    advanced: {
      // Set by Cloudflare's edge, so a client cannot spoof it.
      ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] },
      useSecureCookies: protocol === 'https:',
    },
    telemetry: { enabled: false },
  })
}
