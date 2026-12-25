import { Hono } from 'hono'
import { getSignedCookie, setSignedCookie } from 'hono/cookie'
import { connectBlueskySchema, pickAccountsSchema } from '../../shared/contract'
import { codeChallenge, ConnectFailure, connectStatus, failureCode, findProvider, plainFetch, redirectUri, toHttpError } from '../connect'
import { connectBluesky } from '../connect/bluesky'
import { claimSession, closeSession, openSession, parkAccounts, readParked, saveChannel, savePicked, SESSION_SECONDS, toChoices } from '../connect/store'
import { type AppContext, type AppEnv, HttpError, log, notFound, readJson } from '../lib/http'
import { applySettings } from '../lib/settings'
import { PlatformError } from '../platforms/errors'
import type { OAuthProvider } from '../platforms/types'

export const connectRoutes = new Hono<AppEnv>()
connectRoutes.use('/connect/*', applySettings)

const COOKIE = 'connect'
const cookiePrefix = (env: Env) => (env.PUBLIC_URL.startsWith('https:') ? ('host' as const) : undefined)

/**
 * Remembers in this browser which sign-in it started. The session id alone
 * is not proof: it travels through the platform's pages and our own URLs.
 */
const tieToBrowser = (c: AppContext, sessionId: string) =>
  setSignedCookie(c, COOKIE, sessionId, c.env.BETTER_AUTH_SECRET, {
    httpOnly: true,
    sameSite: 'Lax',
    maxAge: SESSION_SECONDS,
    prefix: cookiePrefix(c.env),
  })

/** The session this browser started, or null when the cookie is missing or was tampered with. */
const browserSession = async (c: AppContext) => (await getSignedCookie(c, c.env.BETTER_AUTH_SECRET, COOKIE, cookiePrefix(c.env))) || null

/** These addresses are opened as pages, so whatever goes wrong ends on the Accounts screen instead of as JSON. */
async function orBackToAccounts(c: AppContext, provider: OAuthProvider, step: () => Promise<Response>): Promise<Response> {
  try {
    return await step()
  } catch (error) {
    const code = failureCode(error)
    // The kind of error only. Its message may quote the platform.
    if (code !== 'cancelled') log('warn', 'connect_failed', { provider: provider.id, code, error: error instanceof Error ? error.name : typeof error })
    return c.redirect(`/accounts?connect_error=${code}`)
  }
}

function requireProvider(c: AppContext): OAuthProvider {
  const provider = findProvider(c.req.param('provider') ?? '')
  if (!provider) throw notFound('That platform')
  return provider
}

connectRoutes.get('/connect/status', (c) => c.json(connectStatus(c.env)))

connectRoutes.post('/connect/bluesky', async (c) => {
  const input = await readJson(c, connectBlueskySchema)
  const account = await connectBluesky(input, plainFetch).catch((error: unknown) => {
    throw error instanceof PlatformError ? toHttpError(error) : error
  })
  return c.json(await saveChannel(c.env, c.get('db'), account))
})

// ------------------------------------------------ picking from what was found

const sessionOver = () => new HttpError(404, 'connect_expired', 'This sign-in has ended. Connect the account again.')

/** What was found in a sign-in, only for the browser that did it. */
async function requireParked(c: AppContext, id: string) {
  const found = (await browserSession(c)) === id ? await readParked(c.env, c.get('db'), id) : null
  if (!found) throw sessionOver()
  return found
}

connectRoutes.get('/connect/pending/:id', async (c) => c.json(await toChoices(c.get('db'), await requireParked(c, c.req.param('id')))))

connectRoutes.post('/connect/pending/:id', async (c) => {
  const id = c.req.param('id')
  const { keys } = await readJson(c, pickAccountsSchema)
  const db = c.get('db')
  const found = await requireParked(c, id)
  const choices = await toChoices(db, found)
  const picked = found.filter((_, index) => keys.includes(choices[index]!.key))
  if (picked.length !== new Set(keys).size) throw new HttpError(422, 'unknown_choice', 'One of these accounts was not part of this sign-in. Pick again.')
  return c.json(await savePicked(c.env, db, id, picked))
})

/** Closing the picker throws the tokens away at once instead of when they run out. */
connectRoutes.delete('/connect/pending/:id', async (c) => {
  const id = c.req.param('id')
  if ((await browserSession(c)) === id) await closeSession(c.get('db'), id)
  return c.body(null, 204)
})

// ------------------------------------------------- to the platform and back

connectRoutes.get('/connect/:provider/start', async (c) => {
  const provider = requireProvider(c)
  return orBackToAccounts(c, provider, async () => {
    if (!provider.isConfigured(c.env)) throw new ConnectFailure('not_configured')
    // The platform returns to the app's address. Started from another address, the cookie and the login would not be there.
    if (new URL(c.req.url).origin !== new URL(c.env.PUBLIC_URL).origin) throw new ConnectFailure('wrong_address')

    const session = await openSession(c.get('db'), provider.id)
    const url = provider.authorizeUrl({
      env: c.env,
      state: session.id,
      codeChallenge: await codeChallenge(session.codeVerifier),
      redirectUri: redirectUri(c.env, provider.id),
    })
    await tieToBrowser(c, session.id)
    return c.redirect(url)
  })
})

connectRoutes.get('/connect/:provider/callback', async (c) => {
  const provider = requireProvider(c)
  return orBackToAccounts(c, provider, async () => {
    const db = c.get('db')
    const { state, code, error } = c.req.query()
    const started = await browserSession(c)

    if (error !== undefined) {
      // Meta and Threads may leave `state` out here, so the cookie says which sign-in to drop.
      if (started) await closeSession(db, started)
      throw new ConnectFailure(error === 'access_denied' ? 'cancelled' : 'refused')
    }
    if (!started || started !== state) throw new ConnectFailure('other_browser')
    const session = await claimSession(db, started, provider.id)
    if (!session) throw new ConnectFailure('expired')
    if (!code) throw new ConnectFailure('refused')

    // Straight away: X's codes live for 30 seconds.
    const found = await provider.exchange({
      env: c.env,
      fetch: plainFetch,
      code,
      codeVerifier: session.codeVerifier,
      redirectUri: redirectUri(c.env, provider.id),
    })
    if (found.length === 0) throw new ConnectFailure('no_accounts')
    await parkAccounts(c.env, db, session, found)
    // Again, so the cookie lasts as long as the time there is to pick.
    await tieToBrowser(c, session.id)
    return c.redirect(`/accounts?connect=${session.id}`)
  })
})
