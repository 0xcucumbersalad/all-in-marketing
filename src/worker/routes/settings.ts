import { and, eq, inArray, isNotNull, ne } from 'drizzle-orm'
import { Hono } from 'hono'
import { type AppKeys, type ConnectProvider, saveKeysSchema, type Settings } from '../../shared/contract'
import type { PlatformId } from '../../shared/platforms'
import { findProvider, isPublicAddress, plainFetch, redirectUri } from '../connect'
import { refusedKeys } from '../connect/check-keys'
import { type Db, schema } from '../db'
import { type AppContext, type AppEnv, HttpError, log, notFound, readJson } from '../lib/http'
import { keysOf, merge, readSaved, saveAddress, savingKeys, withSettings } from '../lib/settings'

const { adAccounts, channels, settings } = schema

export const settingsRoutes = new Hono<AppEnv>()

const APPS: Record<ConnectProvider, { name: string; platforms: PlatformId[] }> = {
  x: { name: 'X', platforms: ['x'] },
  meta: { name: 'Meta', platforms: ['facebook', 'instagram'] },
  threads: { name: 'Threads', platforms: ['threads'] },
}

async function currentSettings(c: AppContext): Promise<Settings> {
  const saved = await readSaved(c.env, c.get('db'))
  const env = merge(c.env, saved)
  const keys = (provider: ConnectProvider): AppKeys => ({
    source: saved.apps[provider] ? 'saved' : keysOf(c.env, provider) ? 'worker' : null,
    id: keysOf(env, provider)?.id ?? null,
    savedAt: saved.apps[provider]?.savedAt ?? null,
    callback: redirectUri(env, provider),
  })
  return {
    address: new URL(env.PUBLIC_URL).origin,
    addressIsPublic: isPublicAddress(env.PUBLIC_URL),
    apps: { x: keys('x'), meta: keys('meta'), threads: keys('threads') },
  }
}

function requireApp(c: AppContext): ConnectProvider {
  const provider = findProvider(c.req.param('provider') ?? '')
  if (!provider) throw notFound('That platform')
  return provider.id
}

const theirs = (provider: ConnectProvider) =>
  and(inArray(channels.platform, APPS[provider].platforms), eq(channels.isDemo, false), ne(channels.status, 'disconnected'))
const signedInAds = and(eq(adAccounts.isDemo, false), isNotNull(adAccounts.credentials))

/** The accounts whose sign-in was made through this platform's app, by name. */
async function connectedThrough(db: Db, provider: ConnectProvider): Promise<string[]> {
  const rows = await db.select({ name: channels.displayName }).from(channels).where(theirs(provider))
  const ads = provider === 'meta' ? await db.select({ name: adAccounts.name }).from(adAccounts).where(signedInAds) : []
  return [...rows, ...ads].map((row) => row.name)
}

const inWords = (names: string[]) => (names.length > 3 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more` : new Intl.ListFormat('en-GB').format(names))

settingsRoutes.get('/settings', async (c) => c.json(await currentSettings(c)))

/** Takes the address of this very request: that it arrived, with the owner's session, is proof that the address works. */
settingsRoutes.post('/settings/address', async (c) => {
  await saveAddress(c.get('db'), new URL(c.req.url).origin)
  return c.json(await currentSettings(c))
})

settingsRoutes.put('/settings/keys/:provider', async (c) => {
  const provider = requireApp(c)
  const { accept, ...pair } = await readJson(c, saveKeysSchema)
  const { name } = APPS[provider]
  const db = c.get('db')

  if (provider !== 'x' && !/^\d+$/.test(pair.id)) {
    throw new HttpError(422, 'invalid', `A ${name} app ID has only digits. Check that the ID and the secret are not swapped.`)
  }
  if (!accept.includes('refused')) {
    const refusal = await refusedKeys(provider, pair, plainFetch)
    if (refusal) {
      const hint = provider === 'threads' ? 'Threads has an ID and a secret of its own, apart from the main ones of the Meta app.' : 'Copy the ID and the secret again, both from the same app.'
      throw new HttpError(422, 'keys_refused', `${name} did not accept these keys. ${hint} (${refusal})`)
    }
  }

  // A sign-in belongs to the app it was made through. A new secret for the same app changes nothing for it.
  const before = keysOf(await withSettings(c.env, db), provider)
  const connected = before && before.id !== pair.id ? await connectedThrough(db, provider) : []
  if (connected.length > 0 && !accept.includes('reconnect')) {
    throw new HttpError(409, 'must_reconnect', `These keys belong to a different app. ${inWords(connected)} will need to be connected again before anything can be posted there.`)
  }

  const { statement } = await savingKeys(c.env, db, provider, pair)
  const now = Date.now()
  await db.batch([
    statement,
    ...(connected.length > 0
      ? [
          db
            .update(channels)
            .set({ status: 'needs_reconnect', statusReason: `The ${name} app keys were changed. Reconnect this account.`, updatedAt: now })
            .where(theirs(provider)),
        ]
      : []),
    ...(connected.length > 0 && provider === 'meta' ? [db.update(adAccounts).set({ tokenExpiresAt: now }).where(signedInAds)] : []),
  ])
  log('info', 'app_keys_saved', { provider, reconnect: connected.length })
  return c.json(await currentSettings(c))
})

/** Removes what was saved here. Keys set as secrets on the Worker, if there are any, count again. */
settingsRoutes.delete('/settings/keys/:provider', async (c) => {
  const provider = requireApp(c)
  const db = c.get('db')
  const connected = await connectedThrough(db, provider)
  if (connected.length > 0) {
    throw new HttpError(409, 'in_use', `${inWords(connected)} ${connected.length === 1 ? 'is' : 'are'} connected through these keys. Disconnect under Accounts first.`)
  }
  await db.delete(settings).where(eq(settings.key, `app:${provider}`))
  log('info', 'app_keys_removed', { provider })
  return c.json(await currentSettings(c))
})
