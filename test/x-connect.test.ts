import { describe, expect, it } from 'vitest'
import { xProvider } from '../src/worker/connect/x'
import { x } from '../src/worker/platforms/x'
import { env, fakeX, json } from './x-fake'

const redirectUri = 'https://runsheet.test/api/connect/x/callback'
const tokens = { token_type: 'bearer', expires_in: 7200, access_token: 'access-1', refresh_token: 'refresh-1' }
const me = { data: { id: '42', name: 'North Lane Cycles', username: 'northlane', profile_image_url: 'https://pbs.twimg.com/profile_images/1/a_normal.jpg' } }
const basic = `Basic ${btoa('client:secret')}`

const exchange = (fetch: typeof globalThis.fetch) => xProvider.exchange({ env, fetch, code: 'the-code', codeVerifier: 'the-verifier', redirectUri })
const refresh = (fetch: typeof globalThis.fetch) => x.refresh!({ env, fetch, credentials: { accessToken: 'access-1', refreshToken: 'refresh-1' } })

describe('authorizeUrl', () => {
  it('asks for posting, media and a refresh token, with an S256 challenge', () => {
    const raw = xProvider.authorizeUrl({ env, state: 'the state', codeChallenge: 'the-challenge', redirectUri })
    const url = new URL(raw)
    expect(url.origin + url.pathname).toBe('https://x.com/i/oauth2/authorize')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: 'code',
      client_id: 'client',
      redirect_uri: redirectUri,
      scope: 'tweet.read tweet.write users.read media offline.access',
      state: 'the state',
      code_challenge: 'the-challenge',
      code_challenge_method: 'S256',
    })
    expect(raw).toContain('scope=tweet.read%20tweet.write')
    expect(raw).not.toContain('secret')
  })
})

describe('exchange', () => {
  it('trades the code as a confidential client and returns the signed-in account', async () => {
    const api = fakeX({ 'POST /2/oauth2/token': json(tokens), 'GET /2/users/me': json(me) })
    const before = Date.now()
    const accounts = await exchange(api.fetch)

    const [token, profile] = api.calls
    expect(token!.headers.get('authorization')).toBe(basic)
    expect(token!.headers.get('content-type')).toBe('application/x-www-form-urlencoded')
    expect(Object.fromEntries(new URLSearchParams(String(token!.body)))).toEqual({
      grant_type: 'authorization_code',
      code: 'the-code',
      redirect_uri: redirectUri,
      code_verifier: 'the-verifier',
    })
    expect(profile!.headers.get('authorization')).toBe('Bearer access-1')

    expect(accounts).toEqual([
      {
        kind: 'channel',
        platform: 'x',
        externalId: '42',
        handle: '@northlane',
        displayName: 'North Lane Cycles',
        avatarUrl: 'https://pbs.twimg.com/profile_images/1/a_bigger.jpg',
        credentials: { accessToken: 'access-1', refreshToken: 'refresh-1' },
        tokenExpiresAt: expect.any(Number),
      },
    ])
    expect(accounts[0]!.tokenExpiresAt! - before).toBeGreaterThanOrEqual(7_200_000)
  })

  it('says to connect again when the code is refused, and to check the keys when those are', async () => {
    const expired = fakeX({ 'POST /2/oauth2/token': json({ error: 'invalid_request', error_description: 'Value passed for the authorization code was invalid.' }, 400) })
    await expect(exchange(expired.fetch)).rejects.toMatchObject({ code: 'auth', message: expect.stringContaining('Connect the account again') })

    const wrongKeys = fakeX({ 'POST /2/oauth2/token': json({ error: 'unauthorized_client', error_description: 'Missing valid authorization header' }, 401) })
    await expect(exchange(wrongKeys.fetch)).rejects.toMatchObject({ code: 'internal', message: expect.stringContaining('X_CLIENT_SECRET') })
  })
})

describe('refresh', () => {
  it('spends the refresh token and returns the next one', async () => {
    const api = fakeX({ 'POST /2/oauth2/token': json({ ...tokens, access_token: 'access-2', refresh_token: 'refresh-2' }) })
    const result = await refresh(api.fetch)

    expect(api.calls[0]!.headers.get('authorization')).toBe(basic)
    expect(Object.fromEntries(new URLSearchParams(String(api.calls[0]!.body)))).toEqual({ grant_type: 'refresh_token', refresh_token: 'refresh-1' })
    expect(result.credentials).toEqual({ accessToken: 'access-2', refreshToken: 'refresh-2' })
    expect(result.tokenExpiresAt).toBeGreaterThan(Date.now() + 7_100_000)
  })

  it('asks to reconnect only when X refuses the token, not when X is down', async () => {
    const revoked = fakeX({ 'POST /2/oauth2/token': json({ error: 'invalid_request', error_description: 'Value passed for the token was invalid.' }, 400) })
    await expect(refresh(revoked.fetch)).rejects.toMatchObject({ code: 'auth', retryable: false })

    const down = fakeX({ 'POST /2/oauth2/token': new Response('', { status: 503 }) })
    await expect(refresh(down.fetch)).rejects.toMatchObject({ code: 'unavailable', retryable: true })
  })
})
