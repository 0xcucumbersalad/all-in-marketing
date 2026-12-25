import { createHash } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { connectErrorText, signInState } from '../src/app/components/accounts/words'
import type { Channel, ConnectChoice, ConnectStatus } from '../src/shared/contract'
import { CONNECT_ERRORS, isPublicAddress } from '../src/worker/connect'
import { decryptJson } from '../src/worker/lib/crypto'
import { PlatformError } from '../src/worker/platforms/errors'
import type { OAuthProvider } from '../src/worker/platforms/types'
import { adAccount, errorCode, type Harness, harness, ORIGIN, page, schema, xAccount } from './connect-fakes'

const fake = vi.hoisted(() => ({
  x: { authorizeUrl: vi.fn<OAuthProvider['authorizeUrl']>(), exchange: vi.fn<OAuthProvider['exchange']>() },
  meta: { authorizeUrl: vi.fn<OAuthProvider['authorizeUrl']>(), exchange: vi.fn<OAuthProvider['exchange']>() },
  connectBluesky: vi.fn(),
}))
vi.mock('../src/worker/connect/x', () => ({ xProvider: { id: 'x', isConfigured: (env: Env) => Boolean(env.X_CLIENT_ID), ...fake.x } }))
vi.mock('../src/worker/connect/meta', () => ({ metaProvider: { id: 'meta', isConfigured: (env: Env) => Boolean(env.META_APP_ID), ...fake.meta } }))
vi.mock('../src/worker/connect/bluesky', () => ({ connectBluesky: fake.connectBluesky }))

const { channels, connectSessions } = schema
const MINUTE = 60_000

let h: Harness
beforeEach(() => {
  h = harness()
  for (const provider of [fake.x, fake.meta]) {
    provider.authorizeUrl.mockImplementation(({ state }) => `https://platform.example/authorize?state=${state}`)
  }
  fake.x.exchange.mockResolvedValue([xAccount])
  fake.meta.exchange.mockResolvedValue([page, adAccount])
})
afterEach(() => {
  vi.useRealTimers()
  vi.resetAllMocks()
  vi.restoreAllMocks()
})

const location = (response: Response) => response.headers.get('location')!
const connectError = (response: Response) => new URL(location(response), ORIGIN).searchParams.get('connect_error')

/** Presses Connect, and gives back the state the platform was sent. */
async function start(browse: ReturnType<Harness['browser']>, provider = 'x') {
  const response = await browse('GET', `/api/connect/${provider}/start`)
  return { response, state: new URL(location(response)).searchParams.get('state')! }
}
async function signIn(browse: ReturnType<Harness['browser']>, provider = 'x') {
  const { state } = await start(browse, provider)
  await browse('GET', `/api/connect/${provider}/callback?state=${state}&code=good`)
  return state
}

describe('starting a sign-in', () => {
  it('sends the platform a PKCE challenge that matches the stored verifier, and our own redirect address', async () => {
    const { state, response } = await start(h.browser())
    const [session] = await h.db.select().from(connectSessions)
    const input = fake.x.authorizeUrl.mock.calls[0]![0]

    expect(response.status).toBe(302)
    expect(session).toMatchObject({ id: state, provider: 'x', accounts: null })
    expect(session!.codeVerifier).toMatch(/^[a-z0-9]{43,128}$/)
    expect(input.codeChallenge).toBe(createHash('sha256').update(session!.codeVerifier).digest('base64url'))
    expect(input.redirectUri).toBe(`${ORIGIN}/api/connect/x/callback`)
    expect(session!.expiresAt).toBeLessThanOrEqual(Date.now() + 15 * MINUTE)
  })

  it('ties the browser with a cookie that scripts and other sites cannot use', async () => {
    const { response } = await start(h.browser())
    const cookie = response.headers.get('set-cookie')!
    expect(cookie).toMatch(/^__Host-connect=/)
    for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/', 'Max-Age=900']) expect(cookie).toContain(flag)
  })

  it('refuses without keys, and from an address the platform would not return to', async () => {
    expect(connectError(await h.browser()('GET', '/api/connect/threads/start'))).toBe('not_configured')
    expect(connectError(await h.browser()('GET', 'http://localhost:5180/api/connect/x/start'))).toBe('wrong_address')
    expect(await h.db.select().from(connectSessions)).toEqual([])
    expect((await h.browser()('GET', '/api/connect/constructor/start')).status).toBe(404)
  })

  it('clears out sessions that ran out', async () => {
    await h.db.insert(connectSessions).values({ id: 'old', provider: 'x', codeVerifier: '', accounts: 'v1.a.b', expiresAt: Date.now() - 1 })
    const { state } = await start(h.browser())
    expect((await h.db.select().from(connectSessions)).map((row) => row.id)).toEqual([state])
  })
})

describe('coming back from the platform', () => {
  it('trades the code once and keeps what was found encrypted for this session', async () => {
    const browse = h.browser()
    const { state } = await start(browse)
    const [{ codeVerifier } = { codeVerifier: '' }] = await h.db.select().from(connectSessions)
    const response = await browse('GET', `/api/connect/x/callback?state=${state}&code=good`)

    expect(location(response)).toBe(`/accounts?connect=${state}`)
    expect(fake.x.exchange).toHaveBeenCalledWith(expect.objectContaining({ code: 'good', codeVerifier, redirectUri: `${ORIGIN}/api/connect/x/callback` }))
    const [session] = await h.db.select().from(connectSessions)
    expect(session!.accounts).not.toContain('SECRET')
    expect(session!.codeVerifier).toBe('')
    expect(await decryptJson(session!.accounts!, h.env.ENCRYPTION_KEY, `connect:${state}`)).toEqual([xAccount])
  })

  it.each([
    ['another state', (state: string) => `state=${state.slice(1)}a&code=good`],
    ['no state', () => 'code=good'],
  ])('refuses %s', async (_, query) => {
    const browse = h.browser()
    const { state } = await start(browse)
    expect(connectError(await browse('GET', `/api/connect/x/callback?${query(state)}`))).toBe('other_browser')
    expect(fake.x.exchange).not.toHaveBeenCalled()
  })

  it('refuses a browser that did not start the sign-in, and leaves it usable for the one that did', async () => {
    const browse = h.browser()
    const { state } = await start(browse)
    expect(connectError(await h.browser()('GET', `/api/connect/x/callback?state=${state}&code=good`))).toBe('other_browser')

    const other = h.browser()
    await start(other)
    expect(connectError(await other('GET', `/api/connect/x/callback?state=${state}&code=good`))).toBe('other_browser')
    expect(fake.x.exchange).not.toHaveBeenCalled()
    expect(location(await browse('GET', `/api/connect/x/callback?state=${state}&code=good`))).toBe(`/accounts?connect=${state}`)
  })

  it('refuses a cookie made up from the state', async () => {
    const { state } = await start(h.browser())
    const { connectRoutes } = await import('../src/worker/routes/connect')
    const response = await connectRoutes.request(`${ORIGIN}/connect/x/callback?state=${state}&code=good`, { headers: { cookie: `__Host-connect=${state}` } }, h.env)
    expect(connectError(response)).toBe('other_browser')
  })

  it('refuses a session of another provider', async () => {
    const browse = h.browser()
    const { state } = await start(browse, 'x')
    expect(connectError(await browse('GET', `/api/connect/meta/callback?state=${state}&code=good`))).toBe('expired')
    expect(fake.meta.exchange).not.toHaveBeenCalled()
  })

  it('refuses after 15 minutes', async () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] })
    const browse = h.browser()
    const { state } = await start(browse)
    vi.setSystemTime(Date.now() + 15 * MINUTE)
    expect(connectError(await browse('GET', `/api/connect/x/callback?state=${state}&code=good`))).toBe('expired')
    expect(fake.x.exchange).not.toHaveBeenCalled()
  })

  it('accepts each state once, also when two callbacks arrive together', async () => {
    const browse = h.browser()
    const { state } = await start(browse)
    const callback = () => browse('GET', `/api/connect/x/callback?state=${state}&code=good`)
    const answers = (await Promise.all([callback(), callback()])).map(location).sort()
    expect(answers).toEqual([`/accounts?connect=${state}`, '/accounts?connect_error=expired'])
    expect(connectError(await callback())).toBe('expired')
    expect(fake.x.exchange).toHaveBeenCalledTimes(1)
    // The replay did not cost the person what was already found.
    expect((await browse('GET', `/api/connect/pending/${state}`)).status).toBe(200)
  })

  it('takes cancelling, with or without the state, as the end of the session', async () => {
    const browse = h.browser()
    await start(browse)
    expect(connectError(await browse('GET', '/api/connect/x/callback?error=access_denied&error_reason=user_denied'))).toBe('cancelled')
    expect(await h.db.select().from(connectSessions)).toEqual([])
  })

  it.each([
    ['refused', new PlatformError('auth', 'code=SECRET-code was refused')],
    ['unavailable', new PlatformError('unavailable', 'SECRET-detail', { retryable: true })],
    ['billing', new PlatformError('billing', 'SECRET-detail')],
    ['rate_limited', new PlatformError('rate_limited', 'SECRET-detail', { retryable: true })],
    ['failed', new Error('SECRET-detail')],
  ])('turns a failed exchange into "%s", without its text in the address or the log', async (code, error) => {
    const lines = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const browse = h.browser()
    const { state } = await start(browse)
    fake.x.exchange.mockRejectedValueOnce(error)
    expect(location(await browse('GET', `/api/connect/x/callback?state=${state}&code=good`))).toBe(`/accounts?connect_error=${code}`)
    expect(JSON.stringify(lines.mock.calls)).not.toMatch(/SECRET|good/)
    expect(await h.db.select().from(connectSessions)).toEqual([])
  })

  it('does not repeat what the platform says went wrong, and says so when nothing was found', async () => {
    const lines = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const browse = h.browser()
    await start(browse)
    expect(location(await browse('GET', '/api/connect/x/callback?error=server_error&error_description=SECRET'))).toBe('/accounts?connect_error=refused')
    const { state } = await start(browse)
    fake.x.exchange.mockResolvedValueOnce([])
    expect(connectError(await browse('GET', `/api/connect/x/callback?state=${state}&code=good`))).toBe('no_accounts')
    expect(JSON.stringify(lines.mock.calls)).not.toContain('SECRET')
  })
})

describe('picking accounts', () => {
  it('lists what was found without credentials, only to the browser that signed in', async () => {
    const browse = h.browser()
    const state = await signIn(browse, 'meta')
    const response = await browse('GET', `/api/connect/pending/${state}`)
    const text = await response.text()
    expect(text).not.toContain('SECRET')
    expect(JSON.parse(text) as ConnectChoice[]).toMatchObject([
      { key: 'facebook:2002', kind: 'channel', platform: 'facebook', alreadyConnected: false },
      { key: 'meta_ads:act_3003', kind: 'ad_account', platform: 'meta_ads', alreadyConnected: false },
    ])

    const stranger = h.browser()
    expect(await errorCode(await stranger('GET', `/api/connect/pending/${state}`))).toBe('connect_expired')
    expect(await errorCode(await stranger('POST', `/api/connect/pending/${state}`, { keys: ['facebook:2002'] }))).toBe('connect_expired')
    await stranger('DELETE', `/api/connect/pending/${state}`)
    expect((await browse('GET', `/api/connect/pending/${state}`)).status).toBe(200)
  })

  it('saves only what was picked, encrypted under the contexts the publisher and the ads code use', async () => {
    const browse = h.browser()
    const state = await signIn(browse, 'meta')
    const response = await browse('POST', `/api/connect/pending/${state}`, { keys: ['facebook:2002', 'meta_ads:act_3003'] })
    expect((await response.clone().json()) as Channel[]).toMatchObject([{ platform: 'facebook', displayName: 'Northside Cycles', status: 'active' }])
    expect(await response.text()).not.toContain('credentials')

    const [channel] = await h.db.select().from(channels)
    const [ads] = await h.db.select().from(schema.adAccounts)
    expect(channel!.credentials).not.toContain('SECRET')
    expect(await decryptJson(channel!.credentials!, h.env.ENCRYPTION_KEY, 'channel:facebook:2002')).toEqual(page.credentials)
    expect(ads).toMatchObject({ externalId: 'act_3003', name: 'Northside Ads', currency: 'EUR', isDemo: false })
    expect(await decryptJson(ads!.credentials!, h.env.ENCRYPTION_KEY, 'ad_account:act_3003')).toEqual(adAccount.credentials)
  })

  it('works once', async () => {
    const browse = h.browser()
    const state = await signIn(browse)
    expect((await browse('POST', `/api/connect/pending/${state}`, { keys: ['x:1001'] })).status).toBe(200)
    expect(await errorCode(await browse('POST', `/api/connect/pending/${state}`, { keys: ['x:1001'] }))).toBe('connect_expired')
    expect(await h.db.select().from(connectSessions)).toEqual([])
  })

  it('refuses an account that was not found, and keeps the session', async () => {
    const browse = h.browser()
    const state = await signIn(browse)
    expect(await errorCode(await browse('POST', `/api/connect/pending/${state}`, { keys: ['x:1001', 'x:9'] }))).toBe('unknown_choice')
    expect(await h.db.select().from(channels)).toEqual([])
    expect((await browse('GET', `/api/connect/pending/${state}`)).status).toBe(200)
  })

  it('saves nothing when one of them cannot be saved', async () => {
    fake.meta.exchange.mockResolvedValueOnce([page, { ...adAccount, currency: undefined }])
    const browse = h.browser()
    const state = await signIn(browse, 'meta')
    expect(await errorCode(await browse('POST', `/api/connect/pending/${state}`, { keys: ['facebook:2002', 'meta_ads:act_3003'] }))).toBe('no_currency')
    expect(await h.db.select().from(channels)).toEqual([])
    expect((await browse('GET', `/api/connect/pending/${state}`)).status).toBe(200)
  })

  it('stops after 15 minutes, and throws the tokens away when the person closes the list', async () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] })
    const browse = h.browser()
    const late = await signIn(browse)
    vi.setSystemTime(Date.now() + 15 * MINUTE)
    expect(await errorCode(await browse('POST', `/api/connect/pending/${late}`, { keys: ['x:1001'] }))).toBe('connect_expired')

    const closed = await signIn(browse)
    expect((await browse('DELETE', `/api/connect/pending/${closed}`)).status).toBe(204)
    expect(await h.db.select().from(connectSessions)).toEqual([])
  })

  it('brings a known account back on the same row, so its posts stay with it', async () => {
    await h.db.insert(channels).values({
      id: 'mine', platform: 'x', externalId: '1001', handle: '@old', displayName: 'Old name', credentials: 'v1.old.old',
      status: 'needs_reconnect', statusReason: 'X signed us out.', refreshLockedUntil: Date.now() + MINUTE, createdAt: 5, updatedAt: 5,
    })
    const browse = h.browser()
    const state = await signIn(browse)
    const choices = (await (await browse('GET', `/api/connect/pending/${state}`)).json()) as ConnectChoice[]
    expect(choices[0]!.alreadyConnected).toBe(true)

    await browse('POST', `/api/connect/pending/${state}`, { keys: ['x:1001'] })
    const rows = await h.db.select().from(channels)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: 'mine', handle: '@northside', status: 'active', statusReason: null, refreshLockedUntil: 0, createdAt: 5 })
    expect(await decryptJson(rows[0]!.credentials!, h.env.ENCRYPTION_KEY, 'channel:x:1001')).toEqual(xAccount.credentials)
  })
})

describe('Bluesky', () => {
  it('saves the account and answers without the password or the tokens', async () => {
    fake.connectBluesky.mockResolvedValue({ ...xAccount, platform: 'bluesky', externalId: 'did:plc:abc', credentials: { accessJwt: 'SECRET-jwt' } })
    const response = await h.browser()('POST', '/api/connect/bluesky', { handle: 'northside.example', appPassword: 'abcd-efgh-ijkl-mnop' })
    expect(await response.text()).not.toMatch(/SECRET|abcd/)
    const [row] = await h.db.select().from(channels).where(eq(channels.platform, 'bluesky'))
    expect(await decryptJson(row!.credentials!, h.env.ENCRYPTION_KEY, 'channel:bluesky:did:plc:abc')).toEqual({ accessJwt: 'SECRET-jwt' })
  })

  it('passes on what Bluesky says when it refuses or cannot be reached', async () => {
    const connect = () => h.browser()('POST', '/api/connect/bluesky', { handle: 'northside.example', appPassword: 'abcd-efgh-ijkl-mnop' })
    fake.connectBluesky.mockRejectedValueOnce(new PlatformError('unavailable', 'Bluesky could not be reached.', { retryable: true }))
    const response = await connect()
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: { code: 'unavailable', message: 'Bluesky could not be reached.' } })
    fake.connectBluesky.mockRejectedValueOnce(new PlatformError('auth', 'Wrong app password.'))
    expect((await connect()).status).toBe(422)
  })
})

describe('status', () => {
  it('says which keys are set and whether Meta can reach us', async () => {
    const status = (await (await h.browser()('GET', '/api/connect/status')).json()) as ConnectStatus
    expect(status).toEqual({ x: true, meta: true, threads: false, publicMedia: true })
  })

  it.each([
    ['https://runsheet.example.com', true],
    ['https://10.example.com', true],
    ['http://runsheet.example.com', false],
    ['https://localhost:5180', false],
    ['https://192.168.1.4', false],
    ['https://172.20.0.2', false],
    ['https://[::1]', false],
    ['https://laptop.local', false],
    ['', false],
  ])('%s is public: %s', (address, expected) => expect(isPublicAddress(address)).toBe(expected))
})

describe('when a sign-in runs out', () => {
  const now = Date.UTC(2026, 11, 25)
  const DAY = 24 * 60 * MINUTE
  const account = (extra: Partial<Channel>): Channel => ({
    id: 'a', platform: 'threads', handle: 'a', displayName: 'A', avatarUrl: null, isDemo: false, status: 'active', statusReason: null, tokenExpiresAt: null, createdAt: 1, ...extra,
  })

  it.each([
    ['far off', { tokenExpiresAt: now + 30 * DAY }, 'Connected', false],
    ['close', { tokenExpiresAt: now + 3.5 * DAY }, 'Sign-in runs out in 3 days', true],
    ['past', { tokenExpiresAt: now - 1 }, 'Sign-in ran out', true],
    ['past on X, which renews itself', { platform: 'x', tokenExpiresAt: now - 1 }, 'Connected', false],
    ['close on Bluesky, which renews itself', { platform: 'bluesky', tokenExpiresAt: now + MINUTE }, 'Connected', false],
    ['refused by X', { platform: 'x', status: 'needs_reconnect', tokenExpiresAt: now + MINUTE }, 'Needs reconnecting', true],
  ] as const)('%s', (_, extra, label, reconnect) => expect(signInState(account(extra), now)).toMatchObject({ label, reconnect }))
})

it('has words on the screen for every error code', () => {
  for (const code of CONNECT_ERRORS) expect(connectErrorText[code], code).toBeTruthy()
})
