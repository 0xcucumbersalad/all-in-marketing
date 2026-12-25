import { createMiddleware } from 'hono/factory'
import type { ConnectProvider } from '../../shared/contract'
import { type Db, schema } from '../db'
import { decryptJson, encryptJson } from './crypto'
import { type AppEnv, describe, log } from './http'

const { settings } = schema

export interface KeyPair {
  id: string
  secret: string
}

/** Where the rest of the Worker reads each platform's keys, whether they came from Settings or from the Worker's own secrets. */
const NAMES = {
  x: ['X_CLIENT_ID', 'X_CLIENT_SECRET'],
  meta: ['META_APP_ID', 'META_APP_SECRET'],
  threads: ['THREADS_APP_ID', 'THREADS_APP_SECRET'],
} as const satisfies Record<ConnectProvider, readonly [keyof Env, keyof Env]>

const PROVIDERS = Object.keys(NAMES) as ConnectProvider[]
const rowKey = (provider: ConnectProvider) => `app:${provider}` as const
const contextOf = (provider: ConnectProvider) => `settings:app:${provider}`

export interface Saved {
  address: string | null
  apps: Partial<Record<ConnectProvider, KeyPair & { savedAt: number }>>
}

export async function readSaved(env: Env, db: Db): Promise<Saved> {
  const rows = await db.select().from(settings)
  const saved: Saved = { address: rows.find((row) => row.key === 'address')?.value ?? null, apps: {} }
  for (const provider of PROVIDERS) {
    const row = rows.find(({ key }) => key === rowKey(provider))
    if (!row) continue
    try {
      saved.apps[provider] = { ...(await decryptJson<KeyPair>(row.value, env.ENCRYPTION_KEY, contextOf(provider))), savedAt: row.updatedAt }
    } catch (error) {
      // Saved with another ENCRYPTION_KEY. Settings then shows none, and saving them again repairs it.
      log('error', 'app_keys_unreadable', { provider, error: describe(error) })
    }
  }
  return saved
}

/** The keys the Worker has of its own, as secrets. Only as a pair: half of one is of no use. */
export function keysOf(env: Env, provider: ConnectProvider): KeyPair | null {
  const [id, secret] = NAMES[provider]
  return env[id] && env[secret] ? { id: env[id], secret: env[secret] } : null
}

/** `env` with what was saved in it. */
export function merge(env: Env, saved: Saved): Env {
  const own: Partial<Env> = {}
  if (saved.address) own.PUBLIC_URL = saved.address
  for (const provider of PROVIDERS) {
    const pair = saved.apps[provider]
    if (!pair) continue
    const [id, secret] = NAMES[provider]
    own[id] = pair.id
    own[secret] = pair.secret
  }
  return { ...env, ...own }
}

/** The environment for anything that talks to a platform: what was saved on the Settings screen wins. */
export const withSettings = async (env: Env, db: Db): Promise<Env> => merge(env, await readSaved(env, db))

/** `withSettings` for the routes behind it. */
export const applySettings = createMiddleware<AppEnv>(async (c, next) => {
  c.env = await withSettings(c.env, c.get('db'))
  await next()
})

function upsert(db: Db, key: typeof settings.$inferInsert.key, value: string) {
  const current = { value, updatedAt: Date.now() }
  return db.insert(settings).values({ key, ...current }).onConflictDoUpdate({ target: settings.key, set: current })
}

/** Not run yet, so that it can go into a batch. Wrapped, because awaiting a bare Drizzle query runs it. */
export const savingKeys = async (env: Env, db: Db, provider: ConnectProvider, pair: KeyPair) => ({
  statement: upsert(db, rowKey(provider), await encryptJson(pair, env.ENCRYPTION_KEY, contextOf(provider))),
})

export const saveAddress = async (db: Db, address: string): Promise<void> => void (await upsert(db, 'address', address))
