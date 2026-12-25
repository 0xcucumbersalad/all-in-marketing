import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { Hono } from 'hono'
import { type Db, getDb, schema } from '../src/worker/db'
import { type AppEnv, errorResponse } from '../src/worker/lib/http'
import type { ConnectedAccount } from '../src/worker/platforms/types'
import { channelRoutes } from '../src/worker/routes/channels'
import { connectRoutes } from '../src/worker/routes/connect'

const MIGRATIONS = path.resolve(import.meta.dirname, '../src/worker/db/migrations')

/** D1's interface over an in-memory SQLite with the real migrations. As in D1, a batch is one transaction. */
function fakeD1(): D1Database {
  const sqlite = new DatabaseSync(':memory:')
  for (const file of readdirSync(MIGRATIONS).filter((name) => name.endsWith('.sql')).sort()) sqlite.exec(readFileSync(path.join(MIGRATIONS, file), 'utf8'))
  sqlite.exec('PRAGMA foreign_keys = ON')

  const prepare = (sql: string, params: SQLInputValue[] = []) => ({
    bind: (...values: SQLInputValue[]) => prepare(sql, values),
    all: async () => ({ success: true, results: sqlite.prepare(sql).all(...params) }),
    run: async () => ({ success: true, results: sqlite.prepare(sql).all(...params) }),
    raw: async () => {
      const statement = sqlite.prepare(sql)
      statement.setReturnArrays(true)
      return statement.all(...params)
    },
  })
  const batch = async (statements: ReturnType<typeof prepare>[]) => {
    sqlite.exec('BEGIN')
    try {
      const results = []
      for (const statement of statements) results.push(await statement.all())
      sqlite.exec('COMMIT')
      return results
    } catch (error) {
      sqlite.exec('ROLLBACK')
      throw error
    }
  }
  return { prepare, batch } as unknown as D1Database
}

export const ORIGIN = 'https://runsheet.example.com'

export interface Harness {
  env: Env
  db: Db
  /** One browser: keeps the cookies it is given, on top of any it starts with. */
  browser(cookies?: Record<string, string>): (method: string, path: string, body?: unknown) => Promise<Response>
}

export function harness(overrides: Partial<Env> = {}): Harness {
  const env = {
    DB: fakeD1(),
    PUBLIC_URL: ORIGIN,
    BETTER_AUTH_SECRET: 'a-secret-for-signing-cookies',
    ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
    X_CLIENT_ID: 'x-id',
    X_CLIENT_SECRET: 'x-secret',
    META_APP_ID: 'meta-id',
    META_APP_SECRET: 'meta-secret',
    THREADS_APP_ID: '',
    THREADS_APP_SECRET: '',
    ...overrides,
  } as Env
  const db = getDb(env)

  const app = new Hono<AppEnv>()
  app.onError((error, c) => errorResponse(c, error))
  app.use(async (c, next) => {
    c.set('db', db)
    await next()
  })
  app.route('/api', channelRoutes)
  app.route('/api', connectRoutes)

  const browser = (cookies: Record<string, string> = {}) => {
    const jar = new Map(Object.entries(cookies))
    return async (method: string, url: string, body?: unknown) => {
      const response = await app.request(
        new URL(url, env.PUBLIC_URL).href,
        {
          method,
          headers: { cookie: [...jar].map(([name, value]) => `${name}=${value}`).join('; '), 'content-type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
        },
        env,
      )
      for (const cookie of response.headers.getSetCookie()) {
        const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie)!
        jar.set(name!, value!)
      }
      return response
    }
  }
  return { env, db, browser }
}

export const xAccount: ConnectedAccount = {
  kind: 'channel',
  platform: 'x',
  externalId: '1001',
  handle: '@northside',
  displayName: 'Northside Cycles',
  avatarUrl: null,
  credentials: { accessToken: 'SECRET-x-access', refreshToken: 'SECRET-x-refresh' },
  tokenExpiresAt: Date.now() + 7_200_000,
}
export const page: ConnectedAccount = {
  ...xAccount,
  platform: 'facebook',
  externalId: '2002',
  handle: 'Northside Cycles',
  credentials: { pageToken: 'SECRET-page' },
  tokenExpiresAt: null,
}
export const adAccount: ConnectedAccount = {
  ...page,
  kind: 'ad_account',
  platform: 'meta_ads',
  externalId: 'act_3003',
  displayName: 'Northside Ads',
  credentials: { userToken: 'SECRET-ads' },
  currency: 'EUR',
}

export const errorCode = async (response: Response) => ((await response.json()) as { error: { code: string } }).error.code

export { schema }
