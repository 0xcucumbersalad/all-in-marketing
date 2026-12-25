import { describe, expect, it } from 'vitest'
import { connectBluesky } from '../src/worker/connect/bluesky'
import { HttpError } from '../src/worker/lib/http'
import { DID, didDoc, fakeNetwork, jwt, PDS } from './bluesky-fake'

const SIGN_IN = 'com.atproto.server.createSession'
const RESOLVE = 'com.atproto.identity.resolveHandle'
const PROFILE = 'app.bsky.actor.getProfile'
const SIGN_OUT = 'com.atproto.server.deleteSession'

const APP_PASSWORD = 'abcd-efgh-ijkl-mnop'
const input = { handle: '@Northside.bsky.social', appPassword: APP_PASSWORD }
const access = (scope = 'com.atproto.appPass') => jwt({ scope, exp: 1_800_000_000 })
const session = (extra = {}) => ({ accessJwt: access(), refreshJwt: 'refresh', handle: 'northside.bsky.social', did: DID, didDoc, email: 'owner@example.com', active: true, ...extra })
const profile = () => [200, { did: DID, displayName: 'Northside Cycles', avatar: 'https://cdn.bsky.app/a.jpg' }] as [number, unknown]
const denied = () => [401, { error: 'AuthenticationRequired', message: 'Invalid identifier or password' }] as [number, unknown]

const failure = async (promise: Promise<unknown>): Promise<HttpError> => {
  const error = await promise.then(() => null, (e: unknown) => e)
  expect(error).toBeInstanceOf(HttpError)
  return error as HttpError
}

describe('connectBluesky', () => {
  it('returns the account and keeps tokens, not the app password', async () => {
    const net = fakeNetwork({ [SIGN_IN]: () => [200, session()], [PROFILE]: profile })
    const account = await connectBluesky(input, net.fetch)
    expect(account).toEqual({
      kind: 'channel',
      platform: 'bluesky',
      externalId: DID,
      handle: '@northside.bsky.social',
      displayName: 'Northside Cycles',
      avatarUrl: 'https://cdn.bsky.app/a.jpg',
      credentials: { did: DID, service: 'https://bsky.social', pds: PDS, accessJwt: access(), refreshJwt: 'refresh' },
      tokenExpiresAt: 1_800_000_000_000,
    })
    expect(JSON.stringify(account)).not.toContain(APP_PASSWORD)
    const [signIn, readProfile] = net.calls
    expect(signIn).toMatchObject({ verb: 'POST', body: { identifier: 'northside.bsky.social', password: APP_PASSWORD } })
    expect(signIn!.url.href).toBe('https://bsky.social/xrpc/com.atproto.server.createSession')
    expect(readProfile!.url.origin).toBe(PDS)
  })

  it('connects without the profile when that request fails', async () => {
    const net = fakeNetwork({ [SIGN_IN]: () => [200, session({ didDoc: undefined })], [PROFILE]: () => [502, {}] })
    expect(await connectBluesky(input, net.fetch)).toMatchObject({ displayName: 'northside.bsky.social', avatarUrl: null, credentials: { pds: 'https://bsky.social' } })
  })

  it.each([
    ['northside', 'northside.bsky.social'],
    ['https://bsky.app/profile/shop.example.com?x=1', 'shop.example.com'],
    ['\u202A@shop.example.com\u202C', 'shop.example.com'],
    ['Owner@Example.com', 'owner@example.com'],
  ])('reads %s as %s', async (handle, identifier) => {
    const net = fakeNetwork({ [SIGN_IN]: () => [200, session()], [PROFILE]: profile })
    await connectBluesky({ ...input, handle }, net.fetch)
    expect(net.calls[0]!.body.identifier).toBe(identifier)
  })

  it.each(['https://127.0.0.1', 'https://localhost', 'https://pds', 'http://pds.example.com', 'https://[::1]'])('sends no password to %s', async (service) => {
    const net = fakeNetwork({})
    expect(await failure(connectBluesky({ ...input, service }, net.fetch))).toMatchObject({ status: 422, code: 'bad_service' })
    expect(net.calls).toHaveLength(0)
  })

  describe('on a server of its own', () => {
    const RECORD = `https://plc.directory/${encodeURIComponent(DID)}`
    const record = (serviceEndpoint: string) => () => [200, { id: DID, service: [{ id: '#atproto_pds', serviceEndpoint }] }] as [number, unknown]
    const own = { ...input, service: 'https://pds.example.com/ignored' }

    it('signs in there when the public record of the account names it', async () => {
      const net = fakeNetwork({ [SIGN_IN]: () => [200, session()], [PROFILE]: profile, [RECORD]: record('https://pds.example.com') })
      expect(await connectBluesky(own, net.fetch)).toMatchObject({ credentials: { service: 'https://pds.example.com', pds: 'https://pds.example.com' } })
      expect(net.calls[0]!.url.origin).toBe('https://pds.example.com')
    })

    it('refuses a server that claims an account it does not hold', async () => {
      const net = fakeNetwork({ [SIGN_IN]: () => [200, session()], [PROFILE]: profile, [RECORD]: record(PDS) })
      expect(await failure(connectBluesky(own, net.fetch))).toMatchObject({ status: 422, code: 'wrong_server' })
    })

    it('does not take its word for it when the record cannot be read', async () => {
      const net = fakeNetwork({ [SIGN_IN]: () => [200, session()], [PROFILE]: profile, [RECORD]: () => [503, {}] })
      expect(await failure(connectBluesky(own, net.fetch))).toMatchObject({ status: 502 })
    })
  })

  it('tells a wrong password from a handle that does not exist', async () => {
    const known = fakeNetwork({ [SIGN_IN]: denied, [RESOLVE]: () => [200, { did: DID }] })
    expect(await failure(connectBluesky(input, known.fetch))).toMatchObject({ status: 422, code: 'wrong_password' })
    const unknown = fakeNetwork({ [SIGN_IN]: denied, [RESOLVE]: () => [400, { error: 'HandleNotFound', message: 'Unable to resolve handle' }] })
    expect(await failure(connectBluesky(input, unknown.fetch))).toMatchObject({ code: 'unknown_handle' })
    const unsure = fakeNetwork({ [SIGN_IN]: denied, [RESOLVE]: () => [503, {}] })
    expect(await failure(connectBluesky(input, unsure.fetch))).toMatchObject({ code: 'wrong_password' })
  })

  it('refuses a main password that worked, and ends the session it opened', async () => {
    const net = fakeNetwork({ [SIGN_IN]: () => [200, session({ accessJwt: access('com.atproto.access') })], [SIGN_OUT]: () => new Response(null) })
    const error = await failure(connectBluesky({ ...input, appPassword: 'hunter2 hunter2' }, net.fetch))
    expect(error).toMatchObject({ status: 422, code: 'main_password' })
    expect(error.message).not.toContain('hunter2')
    expect(net.sent(SIGN_OUT)[0]!.headers.get('authorization')).toBe('Bearer refresh')
  })

  it('explains the two-factor prompt', async () => {
    const net = fakeNetwork({ [SIGN_IN]: () => [401, { error: 'AuthFactorTokenRequired', message: 'A sign in code has been sent' }] })
    expect(await failure(connectBluesky({ ...input, appPassword: 'my main password' }, net.fetch))).toMatchObject({ code: 'two_factor', message: expect.stringContaining('main password') })
  })

  it.each([
    [() => [200, session({ active: false, status: 'deactivated' })] as [number, unknown], { status: 422, code: 'account_inactive' }],
    [() => [401, { error: 'AccountTakedown' }] as [number, unknown], { status: 422, code: 'account_inactive' }],
    [() => [429, {}] as [number, unknown], { status: 429, code: 'rate_limited' }],
    [() => new TypeError('fetch failed'), { status: 502, code: 'unavailable' }],
    [() => new Response('<h1>Not found</h1>', { status: 404 }), { status: 502, code: 'unavailable' }],
  ])('case %#', async (answer, expected) => {
    expect(await failure(connectBluesky(input, fakeNetwork({ [SIGN_IN]: answer }).fetch))).toMatchObject(expected)
  })
})
