import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from '../src/worker/app'
import { getAuth } from '../src/worker/auth'
import { createTestEnv, type TestEnv } from './support/env'

const ORIGIN = 'https://runsheet.example.com'
const OWNER = { email: 'owner@example.com', password: 'correct horse battery' }

let t: TestEnv
beforeEach(async () => {
  for (const level of ['info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
  t = createTestEnv()
  Object.assign(t.env, { PUBLIC_URL: ORIGIN, BETTER_AUTH_SECRET: 'x'.repeat(44), ENCRYPTION_KEY: 'A'.repeat(43) + '=' })
  await getAuth(t.env, t.db, ORIGIN, { allowSignUp: true }).api.signUpEmail({ body: { ...OWNER, name: 'Owner' } })
})
afterEach(() => {
  vi.restoreAllMocks()
})

const request = (method: string, path: string, { body, cookie = '', origin = ORIGIN }: { body?: unknown; cookie?: string; origin?: string } = {}) =>
  app.request(
    `${ORIGIN}${path}`,
    {
      method,
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.9', cookie, ...(method === 'GET' ? {} : { origin }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    t.env,
  )
async function signIn(): Promise<string> {
  const response = await request('POST', '/api/auth/sign-in/email', { body: OWNER })
  expect(response.status).toBe(200)
  return response.headers.getSetCookie().map((line) => line.split(';')[0]).join('; ')
}

describe('signing in', () => {
  it('opens the app, and signing out ends every copy of the session at once', async () => {
    const cookie = await signIn()
    expect((await request('GET', '/api/me', { cookie })).status).toBe(200)
    expect((await request('POST', '/api/auth/sign-out', { cookie, body: {} })).status).toBe(200)
    expect((await request('GET', '/api/me', { cookie })).status).toBe(401)
  })

  it('stops guessing after ten tries', async () => {
    const statuses: number[] = []
    for (let i = 0; i < 12; i++) statuses.push((await request('POST', '/api/auth/sign-in/email', { body: { ...OWNER, password: 'wrong password' } })).status)
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(401))
    expect(statuses.slice(10)).toEqual([429, 429])
  })
})

describe('strangers', () => {
  it('cannot make the app store anything by asking for made-up addresses', async () => {
    for (const path of ['/api/auth/x', `/api/auth/${'a'.repeat(5_000)}`, '/api/auth/get-session', '/api/auth/ok']) expect((await request('GET', path)).status).toBe(401)
    expect((await request('POST', '/api/auth/sign-up/email', { body: { ...OWNER, email: 'other@example.com', name: 'Other' } })).status).toBe(401)
    expect(t.d1.rows('SELECT * FROM rate_limit')).toEqual([])
  })

  it('cannot change anything from another site', async () => {
    const cookie = await signIn()
    expect((await request('POST', '/api/posts', { cookie, origin: 'https://evil.example', body: {} })).status).toBe(403)
  })
})
