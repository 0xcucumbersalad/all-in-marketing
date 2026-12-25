import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { connectErrorText } from '../src/app/components/accounts/words'
import type { Settings } from '../src/shared/contract'
import { CONNECT_ERRORS } from '../src/worker/connect'
import { app } from '../src/worker/app'
import { getAuth } from '../src/worker/auth'
import { schema } from '../src/worker/db'
import { withSettings } from '../src/worker/lib/settings'
import { consumePublishBatch } from '../src/worker/publish/consumer'
import type { PublishDeps } from '../src/worker/publish/deps'
import { runScheduled } from '../src/worker/publish/scheduled'
import { addChannel, addPost } from './support/data'
import { createBatch, createTestEnv, type TestEnv } from './support/env'

const ORIGIN = 'https://runsheet.example.com'
const OWNER = { email: 'owner@example.com', password: 'correct horse battery' }
const META = { id: '1234567890123456', secret: 'meta-secret-value' }
const X = { id: 'x-client-id-value', secret: 'x-client-secret-value' }

let t: TestEnv
let cookie: string
let platform: ReturnType<typeof vi.fn<typeof fetch>>
let logged: string[]
beforeEach(async () => {
  logged = []
  for (const level of ['info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((line) => void logged.push(String(line)))
  platform = vi.fn<typeof fetch>(async () => Response.json({ access_token: 'app-token' }))
  vi.stubGlobal('fetch', platform)
  t = createTestEnv()
  Object.assign(t.env, { PUBLIC_URL: ORIGIN, BETTER_AUTH_SECRET: 'x'.repeat(44), SETUP_CODE: 'setup-code' })
  await getAuth(t.env, t.db, ORIGIN, { allowSignUp: true }).api.signUpEmail({ body: { ...OWNER, name: 'Owner' } })
  const response = await request('POST', '/api/auth/sign-in/email', OWNER)
  cookie = response.headers.getSetCookie().map((line) => line.split(';')[0]).join('; ')
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const request = (method: string, path: string, body?: unknown, origin = ORIGIN) =>
  app.request(
    `${origin}${path}`,
    {
      method,
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.9', cookie: cookie ?? '', ...(method === 'GET' ? {} : { origin }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    t.env,
  )
const settings = async () => (await (await request('GET', '/api/settings')).json()) as Settings
const errorOf = async (response: Response) => ({ status: response.status, ...((await response.json()) as { error: { code: string; message: string } }).error })
const refuse = (error: object, status = 400) => platform.mockImplementation(async () => Response.json({ error }, { status }))

describe('saving keys', () => {
  it('stores them encrypted, gives back the ID only, and turns the platform on', async () => {
    expect((await settings()).apps.x).toEqual({ source: null, id: null, savedAt: null, callback: `${ORIGIN}/api/connect/x/callback` })
    const response = await request('PUT', '/api/settings/keys/x', { id: ` ${X.id}\n`, secret: X.secret })
    const text = await response.text()

    expect(response.status).toBe(200)
    expect(JSON.parse(text).apps.x).toMatchObject({ source: 'saved', id: X.id, savedAt: expect.any(Number) })
    expect(text).not.toContain(X.secret)
    expect(JSON.stringify(t.d1.rows('SELECT * FROM settings'))).not.toContain(X.id)
    expect(logged.join()).not.toContain(X.secret)
    expect(await (await request('GET', '/api/connect/status')).json()).toMatchObject({ x: true, meta: false })

    const start = await request('GET', '/api/connect/x/start')
    expect(new URL(start.headers.get('location')!).searchParams.get('client_id')).toBe(X.id)
  })

  it('wins over secrets on the Worker, which count again once removed', async () => {
    Object.assign(t.env, { X_CLIENT_ID: 'worker-id', X_CLIENT_SECRET: 'worker-secret' })
    expect((await settings()).apps.x).toMatchObject({ source: 'worker', id: 'worker-id', savedAt: null })
    await request('PUT', '/api/settings/keys/x', X)
    expect(await withSettings(t.env, t.db)).toMatchObject({ X_CLIENT_ID: X.id, X_CLIENT_SECRET: X.secret })
    expect((await (await request('DELETE', '/api/settings/keys/x')).json()) as Settings).toMatchObject({ apps: { x: { source: 'worker', id: 'worker-id' } } })
  })

  it('needs the owner, and a request from our own page', async () => {
    const mine = cookie
    cookie = ''
    for (const [method, path] of [['GET', ''], ['PUT', '/keys/x'], ['DELETE', '/keys/x'], ['POST', '/address']] as const) {
      expect((await request(method, `/api/settings${path}`, method === 'GET' ? undefined : X)).status).toBe(401)
    }
    cookie = mine
    const elsewhere = await app.request(`${ORIGIN}/api/settings/keys/x`, { method: 'PUT', headers: { cookie, origin: 'https://evil.example', 'content-type': 'application/json' }, body: JSON.stringify(X) }, t.env)
    expect(elsewhere.status).toBe(403)
    expect(t.d1.rows('SELECT * FROM settings')).toEqual([])
  })

  it.each([
    ['x', { ...X, secret: 'two words here' }, /space/],
    ['x', { ...X, secret: 'abc' }, /too short/],
    ['meta', { id: META.secret, secret: META.id }, /swapped/],
  ])('refuses what cannot be a key: %s %j', async (provider, body, message) => {
    expect(await errorOf(await request('PUT', `/api/settings/keys/${provider}`, body))).toMatchObject({ status: 422, code: 'invalid', message: expect.stringMatching(message) })
  })
})

describe('checking keys with the platform', () => {
  it.each([
    ['meta', { message: 'Invalid Client ID', type: 'OAuthException', code: 101 }, 'Meta says: Invalid Client ID'],
    ['threads', { message: 'Invalid client_id: 1', type: 'OAuthException', code: 1 }, 'Threads says: Invalid client_id'],
  ])('does not save keys that %s turns down, unless told to', async (provider, error, said) => {
    refuse(error)
    expect(await errorOf(await request('PUT', `/api/settings/keys/${provider}`, META))).toMatchObject({ status: 422, code: 'keys_refused', message: expect.stringContaining(said) })
    expect(t.d1.rows('SELECT * FROM settings')).toEqual([])
    expect((await request('PUT', `/api/settings/keys/${provider}`, { ...META, accept: ['refused'] })).status).toBe(200)
  })

  it('sends Meta the secret in the body, and never repeats a secret that the platform quotes', async () => {
    refuse({ message: `Bad secret ${META.secret}`, code: 1 })
    const { message } = await errorOf(await request('PUT', '/api/settings/keys/meta', META))
    expect(message).toContain('[secret]')
    expect(message).not.toContain(META.secret)
    expect(String(platform.mock.calls[0]![0])).not.toContain(META.secret)
  })

  it.each([
    ['is down', async () => new Response('', { status: 503 })],
    ['cannot be reached', async () => Promise.reject(new TypeError('fetch failed'))],
    ['is limiting us', async () => Response.json({ error: { message: 'Too many calls', code: 4 } }, { status: 400 })],
    ['answers with a page', async () => new Response('<html>', { status: 400 })],
  ])('saves anyway when the platform %s, because that says nothing about the keys', async (_, answer) => {
    platform.mockImplementation(answer)
    expect((await request('PUT', '/api/settings/keys/meta', META)).status).toBe(200)
  })
})

describe('keys that accounts already depend on', () => {
  const NEW_APP = { id: '9999999999999999', secret: 'another-secret' }
  const statuses = () => t.d1.rows<{ id: string; status: string }>('SELECT id, status FROM channels ORDER BY id').map((row) => `${row.id} ${row.status}`)

  beforeEach(async () => {
    await request('PUT', '/api/settings/keys/meta', META)
    await addChannel(t.env, t.db, { id: 'a-page', platform: 'facebook', displayName: 'Shop Page' })
    await addChannel(t.env, t.db, { id: 'b-demo', platform: 'instagram', isDemo: true })
    await addChannel(t.env, t.db, { id: 'c-x', platform: 'x' })
    await t.db.insert(schema.adAccounts).values({ id: 'ads', externalId: 'act_1', name: 'Shop Ads', currency: 'EUR', credentials: 'v1.a.b', createdAt: 1 })
  })

  it('asks before moving to another app, then marks only the accounts of that platform', async () => {
    expect(await errorOf(await request('PUT', '/api/settings/keys/meta', NEW_APP))).toMatchObject({ status: 409, code: 'must_reconnect', message: expect.stringContaining('Shop Page and Shop Ads') })
    expect((await settings()).apps.meta.id).toBe(META.id)
    expect(statuses()).toEqual(['a-page active', 'b-demo active', 'c-x active'])

    expect((await request('PUT', '/api/settings/keys/meta', { ...NEW_APP, accept: ['reconnect'] })).status).toBe(200)
    expect(statuses()).toEqual(['a-page needs_reconnect', 'b-demo active', 'c-x active'])
    expect(t.d1.rows<{ expires: number }>('SELECT token_expires_at AS expires FROM ad_accounts')[0]!.expires).toBeLessThanOrEqual(Date.now())
  })

  it('takes a new secret for the same app without disturbing anyone', async () => {
    expect((await request('PUT', '/api/settings/keys/meta', { ...META, secret: 'rotated-secret' })).status).toBe(200)
    expect(statuses()).toEqual(['a-page active', 'b-demo active', 'c-x active'])
    expect((await withSettings(t.env, t.db)).META_APP_SECRET).toBe('rotated-secret')
  })

  it('does not remove keys in use', async () => {
    expect(await errorOf(await request('DELETE', '/api/settings/keys/meta'))).toMatchObject({ status: 409, code: 'in_use', message: expect.stringContaining('Shop Page and Shop Ads are connected') })
    expect((await settings()).apps.meta.source).toBe('saved')
  })
})

describe('the app address', () => {
  it('becomes the one the owner is at, for sign-ins and for media', async () => {
    const other = 'https://posts.example.com'
    await request('PUT', '/api/settings/keys/x', X)
    const refused = await request('GET', '/api/connect/x/start', undefined, other)
    expect(refused.headers.get('location')).toBe('/accounts?connect_error=wrong_address')

    const moved = (await (await request('POST', '/api/settings/address', {}, other)).json()) as Settings
    expect(moved).toMatchObject({ address: other, addressIsPublic: true, apps: { x: { callback: `${other}/api/connect/x/callback` } } })
    const start = await request('GET', '/api/connect/x/start', undefined, other)
    expect(new URL(start.headers.get('location')!).searchParams.get('redirect_uri')).toBe(`${other}/api/connect/x/callback`)
    expect((await withSettings(t.env, t.db)).PUBLIC_URL).toBe(other)
  })

  it('is learned when the owner account is created', async () => {
    t.env.PUBLIC_URL = 'https://all-in-marketing.example.workers.dev'
    t.d1.sqlite.exec('DELETE FROM user')
    const wrong = await request('POST', '/api/setup', { ...OWNER, name: 'Owner', code: 'nope-nope' })
    expect(wrong.status).toBe(403)
    expect(t.d1.rows('SELECT * FROM settings')).toEqual([])
    expect((await request('POST', '/api/setup', { ...OWNER, name: 'Owner', code: 'setup-code' })).status).toBe(200)
    expect(t.d1.rows('SELECT key, value FROM settings')).toEqual([{ key: 'address', value: ORIGIN }])
  })
})

describe('work that runs without a request', () => {
  it('publishes and renews sign-ins with the saved keys', async () => {
    await request('PUT', '/api/settings/keys/x', X)
    const seen: Record<string, string> = {}
    const adapter = {
      platform: 'x' as const,
      refreshWithinMs: 60_000,
      refresh: vi.fn(async ({ env }: { env: Env }) => {
        seen.refresh = env.X_CLIENT_SECRET
        return { credentials: { token: 'token-2' }, tokenExpiresAt: Date.now() + 7_200_000 }
      }),
      publish: vi.fn(async ({ env }: { env: Env }) => {
        seen.publish = env.X_CLIENT_SECRET
        return { kind: 'published' as const, externalId: '1', url: null }
      }),
    }
    const deps = { adapterFor: () => adapter, fetch: platform } as unknown as PublishDeps
    const channel = await addChannel(t.env, t.db, { platform: 'x' })
    const { targetIds } = await addPost(t.db, [channel.id], { status: 'queued' })
    await consumePublishBatch(createBatch(targetIds).batch, t.env, deps)

    await addChannel(t.env, t.db, { platform: 'x', tokenExpiresAt: Date.now() + 1_000 })
    await runScheduled(t.env, Date.now(), deps)
    expect(seen).toEqual({ publish: X.secret, refresh: X.secret })
  })

  it('hands a job back when the settings cannot be read, without having claimed it', async () => {
    const channel = await addChannel(t.env, t.db, { platform: 'x' })
    const { targetIds } = await addPost(t.db, [channel.id], { status: 'queued' })
    t.d1.beforeStatement = (sql) => {
      if (sql.includes('"settings"')) throw new Error('D1 is down')
    }
    const { batch, settled } = createBatch(targetIds)
    await consumePublishBatch(batch, t.env)
    expect(settled).toEqual([{ [targetIds[0]!]: 'retry' }])
    expect(t.d1.rows<{ status: string }>('SELECT status FROM post_targets')[0]!.status).toBe('queued')
  })

  it('treats keys saved under another ENCRYPTION_KEY as missing instead of breaking the app', async () => {
    await request('PUT', '/api/settings/keys/x', X)
    t.env.ENCRYPTION_KEY = Buffer.alloc(32, 9).toString('base64')
    expect((await settings()).apps.x.source).toBeNull()
    expect(logged.join()).toContain('app_keys_unreadable')
    expect((await request('PUT', '/api/settings/keys/x', X)).status).toBe(200)
    expect((await settings()).apps.x.source).toBe('saved')
  })
})

it('has words for every way a sign-in can end', () => {
  for (const code of CONNECT_ERRORS) expect(connectErrorText[code], code).toBeTruthy()
})
