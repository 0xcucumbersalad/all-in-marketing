import { z } from 'zod'
import type { ConnectBlueskyInput } from '../../shared/contract'
import { HttpError } from '../lib/http'
import {
  accessExpiresAt,
  type BlueskyCredentials,
  DEFAULT_SERVICE,
  pdsFrom,
  publicHttpsUrl,
  readClaims,
  type Session,
  sessionSchema,
  toCredentials,
  xrpc,
  XrpcError,
} from '../platforms/bluesky-api'
import { isHandle } from '../platforms/bluesky-text'
import { callPlatform, PlatformError } from '../platforms/errors'
import type { ConnectedAccount, Fetcher } from '../platforms/types'

const HOW_TO = 'Create an app password in Bluesky under Settings, Privacy and security, App passwords, and use that here.'
const APP_PASSWORD = /^[a-z0-9]{4}(-[a-z0-9]{4}){3}$/i

/** Signs in with an app password. Throws HttpError with a clear message when Bluesky refuses it. */
export async function connectBluesky(input: ConnectBlueskyInput, fetcher: Fetcher): Promise<ConnectedAccount> {
  const service = readService(input.service)
  const identifier = readIdentifier(input.handle, service)
  const session = await signIn(fetcher, service, identifier, input.appPassword)

  if (session.active === false) {
    throw new HttpError(422, 'account_inactive', `This Bluesky account is ${session.status === 'deactivated' ? 'deactivated' : 'not active'}. Sort that out at bsky.app, then connect it.`)
  }
  // A main password opens everything, including deleting the account. Servers
  // that mark every session this way are given the benefit of the doubt when
  // the password has the shape of an app password.
  if (readClaims(session.accessJwt).scope === 'com.atproto.access' && !APP_PASSWORD.test(input.appPassword)) {
    await signOut(fetcher, service, session)
    throw new HttpError(422, 'main_password', `That is the account's main password, so we did not keep it. ${HOW_TO}`)
  }

  const credentials = toCredentials(session, service)
  if (service !== DEFAULT_SERVICE) {
    await assertHosts(fetcher, service, session)
    credentials.pds = service
  }
  const profile = await readProfile(fetcher, credentials)
  return {
    kind: 'channel',
    platform: 'bluesky',
    externalId: session.did,
    handle: `@${session.handle}`,
    displayName: profile.displayName?.trim() || session.handle,
    avatarUrl: profile.avatar ?? null,
    credentials,
    tokenExpiresAt: accessExpiresAt(session.accessJwt),
  }
}

// ------------------------------------------------------------------- input

function readService(service = DEFAULT_SERVICE): string {
  const url = publicHttpsUrl(service)
  if (!url) throw new HttpError(422, 'bad_service', 'Enter the public https address of the server that hosts the account, such as https://pds.example.com.')
  return url.origin
}

/** Accepts what people paste: `@name`, a profile link, or a bare `name` on bsky.social. Email and DID work too. */
function readIdentifier(value: string, service: string): string {
  const typed = value
    // Handles copied from the app can carry invisible direction marks.
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, '')
    .trim()
    .replace(/^https:\/\/bsky\.app\/profile\/([^/?#]+).*$/i, '$1')
    .replace(/^@/, '')
  if (typed.startsWith('did:')) return typed
  const name = typed.toLowerCase()
  if (name.includes('@') || isHandle(name)) return name
  if (service === DEFAULT_SERVICE && isHandle(`${name}.bsky.social`) && !name.includes('.')) return `${name}.bsky.social`
  throw new HttpError(422, 'bad_handle', 'Enter the full handle, such as name.bsky.social.')
}

// ----------------------------------------------------------------- sign-in

async function signIn(fetcher: Fetcher, service: string, identifier: string, password: string): Promise<Session> {
  try {
    return await xrpc({
      fetch: fetcher,
      host: service,
      method: 'com.atproto.server.createSession',
      verb: 'POST',
      json: { identifier, password },
      answer: sessionSchema,
    })
  } catch (error) {
    if (error instanceof XrpcError) throw await explainSignIn(error, fetcher, service, identifier, password)
    if (!(error instanceof PlatformError)) throw error
    if (error.code === 'rate_limited') throw new HttpError(429, 'rate_limited', 'Bluesky is limiting sign-in attempts for this account. Wait a few minutes, then try again.')
    throw new HttpError(502, 'unavailable', `${hostName(service)} could not be reached. Check the address and try again in a minute.`)
  }
}

async function explainSignIn(error: XrpcError, fetcher: Fetcher, service: string, identifier: string, password: string): Promise<HttpError> {
  if (error.code === 'AuthFactorTokenRequired') {
    return new HttpError(422, 'two_factor', `Bluesky asked for an emailed sign-in code, which it only does for the account's main password. ${HOW_TO}`)
  }
  if (error.code === 'AccountTakedown') {
    return new HttpError(422, 'account_inactive', 'Bluesky has taken this account down, so it cannot be connected. Sign in at bsky.app to see why.')
  }
  if (error.status === 401) {
    // Bluesky gives the same answer for a wrong handle and a wrong password, so ask about the handle.
    if (isHandle(identifier) && !(await handleExists(fetcher, service, identifier))) {
      return new HttpError(422, 'unknown_handle', `There is no Bluesky account called @${identifier}. Check the spelling.`)
    }
    if (!APP_PASSWORD.test(password)) {
      return new HttpError(422, 'wrong_password', `Bluesky did not accept that password. It does not look like an app password, which has the form xxxx-xxxx-xxxx-xxxx. ${HOW_TO}`)
    }
    const elsewhere = service === DEFAULT_SERVICE ? ' If the account is on its own server, enter the address of that server too.' : ''
    return new HttpError(422, 'wrong_password', `Bluesky did not accept that app password. Check it for typos, or create a new one.${elsewhere}`)
  }
  if (error.status === 400) return new HttpError(422, 'refused', `Bluesky refused the sign-in: ${error.message}`)
  return new HttpError(502, 'unavailable', `${hostName(service)} did not answer like a Bluesky server. Check the address.`)
}

/** True when in doubt, so a lookup problem is never blamed on the handle. */
async function handleExists(fetcher: Fetcher, service: string, handle: string): Promise<boolean> {
  try {
    await xrpc({ fetch: fetcher, host: service, method: 'com.atproto.identity.resolveHandle', verb: 'GET', params: { handle }, answer: z.object({ did: z.string() }) })
    return true
  } catch (error) {
    return !(error instanceof XrpcError && error.status === 400)
  }
}

/**
 * Any server can say it holds any account. Believing one would let it replace
 * the sign-in of an account that is already connected and collect its posts,
 * so the account's own public record has to name this server.
 */
async function assertHosts(fetcher: Fetcher, service: string, { did, handle }: Session): Promise<void> {
  const home = await readHome(fetcher, did)
  if (home === service) return
  if (home === null) throw new HttpError(502, 'unavailable', `We could not check which server @${handle} belongs to, so it was not connected. Try again in a minute.`)
  throw new HttpError(422, 'wrong_server', `@${handle} belongs to ${hostName(home)}, not to ${hostName(service)}, so it was not connected. If ${hostName(home)} is right, enter that server.`)
}

/** https://atproto.com/specs/did */
async function readHome(fetcher: Fetcher, did: string): Promise<string | null> {
  const record = did.startsWith('did:plc:') ? `https://plc.directory/${encodeURIComponent(did)}` : `https://${did.replace(/^did:web:/, '')}/.well-known/did.json`
  const url = publicHttpsUrl(record)
  if (!url) return null
  try {
    const response = await callPlatform(fetcher, url, { headers: { Accept: 'application/json' } }, { platform: 'Bluesky', timeoutMs: 10_000 })
    return response.ok ? pdsFrom(await response.json()) : null
  } catch {
    return null
  }
}

/** Best effort: the session is dropped here either way. */
async function signOut(fetcher: Fetcher, service: string, session: Session): Promise<void> {
  await xrpc({ fetch: fetcher, host: service, method: 'com.atproto.server.deleteSession', verb: 'POST', token: session.refreshJwt, answer: z.unknown() }).catch(() => null)
}

const profileSchema = z.object({ displayName: z.string().optional(), avatar: z.url({ protocol: /^https$/ }).optional().catch(undefined) })

/** The name and picture are decoration, so a failure here does not stop the account from connecting. */
const readProfile = (fetcher: Fetcher, credentials: BlueskyCredentials): Promise<z.output<typeof profileSchema>> =>
  xrpc({
    fetch: fetcher,
    host: credentials.pds,
    method: 'app.bsky.actor.getProfile',
    verb: 'GET',
    token: credentials.accessJwt,
    params: { actor: credentials.did },
    answer: profileSchema,
  }).catch(() => ({}))

const hostName = (service: string) => new URL(service).hostname
