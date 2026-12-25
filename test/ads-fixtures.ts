import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { Hono } from 'hono'
import { vi } from 'vitest'
import type { Ad, CreateAdInput } from '../src/shared/contract'
import { getDb } from '../src/worker/db'
import { encryptJson } from '../src/worker/lib/crypto'
import { type AppEnv, errorResponse } from '../src/worker/lib/http'
import { adRoutes } from '../src/worker/routes/ads'

// The ad routes on a real SQLite database, with a stand-in for Meta that keeps
// campaigns, ad sets and ads in memory and can be told to misbehave.

export const NOW = Date.UTC(2026, 11, 25, 12)
export const DAY = 86_400_000
export const TOKEN = 'user-token-secret'
const KEY = Buffer.alloc(32, 7).toString('base64')

// ----------------------------------------------------------------- database

/** Enough of D1 for drizzle, over node:sqlite. */
function fakeD1(sqlite: DatabaseSync) {
  const statement = (sql: string, params: SQLInputValue[] = []) => {
    const all = () => ({ results: sqlite.prepare(sql).all(...params), success: true, meta: {} })
    return {
      bind: (...values: SQLInputValue[]) => statement(sql, values),
      all: async () => all(),
      run: async () => all(),
      raw: async () => {
        const prepared = sqlite.prepare(sql)
        prepared.setReturnArrays(true)
        return prepared.all(...params)
      },
    }
  }
  return {
    prepare: (sql: string) => statement(sql),
    async batch(statements: ReturnType<typeof statement>[]) {
      sqlite.exec('BEGIN')
      try {
        const results = []
        for (const one of statements) results.push(await one.all())
        sqlite.exec('COMMIT')
        return results
      } catch (error) {
        sqlite.exec('ROLLBACK')
        throw error
      }
    },
  }
}

// --------------------------------------------------------------------- Meta

export interface MetaCall {
  method: string
  path: string
  params: Record<string, string>
  headers: Headers
  url: string
}
type Answer = Response | 'timeout' | undefined

export const graphError = (error: object, status = 400) => Response.json({ error }, { status })

export class FakeMeta {
  calls: MetaCall[] = []
  /** Status and fields by id. */
  objects = new Map<string, Record<string, string>>()
  account: Record<string, unknown> = { account_status: 1, currency: 'USD', min_daily_budget: 100, min_campaign_group_spend_cap: '10000' }
  /** Answers instead of the normal behaviour when it returns something. */
  intercept: (call: MetaCall) => Answer | Promise<Answer> = () => undefined
  private keys = new Map<string, string>()

  fetch = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input))
    const sent = init.method === 'POST' ? (init.body as URLSearchParams) : url.searchParams
    const call: MetaCall = { method: init.method ?? 'GET', path: url.pathname.replace(/^\/v[\d.]+\//, ''), params: Object.fromEntries(sent), headers: new Headers(init.headers), url: url.href }
    this.calls.push(call)
    const answer = await this.intercept(call)
    if (answer === 'timeout') throw new DOMException('The operation timed out.', 'TimeoutError')
    return answer ?? this.respond(call)
  }

  /** The normal behaviour, also for an intercept that lets a request through and then loses the answer. */
  respond({ method, path: target, params, headers }: MetaCall): Response {
    if (target.startsWith('act_')) {
      if (method === 'GET') return Response.json(this.account)
      const key = headers.get('X-Client-Idempotent-Key') ?? ''
      const id = this.keys.get(key) ?? String(1000 + this.objects.size)
      this.keys.set(key, id)
      if (!this.objects.has(id)) this.objects.set(id, { ...params, kind: target.split('/')[1]! })
      return Response.json({ id })
    }
    const object = this.objects.get(target)
    if (!object) return graphError({ message: 'Unsupported request', code: 100, error_subcode: 33 })
    if (method === 'POST') Object.assign(object, params)
    if (method === 'DELETE') object.status = 'DELETED'
    if (method !== 'GET') return Response.json({ success: true })

    const parent = (id: string | undefined) => this.objects.get(id ?? '')
    if (object.kind === 'adsets') {
      const { daily_budget = '0', lifetime_budget = '0', end_time } = object
      return Response.json({ id: target, daily_budget, lifetime_budget, end_time: new Date(Number(end_time) * 1000).toISOString().replace('.000Z', '+0000'), campaign: { spend_cap: parent(object.campaign_id)?.spend_cap } })
    }
    const adSet = parent(object.adset_id)
    return Response.json({ id: target, status: object.status, effective_status: object.effective_status ?? object.status, adset: { status: adSet?.status }, campaign: { status: parent(adSet?.campaign_id)?.status } })
  }

  /** Every write, as `POST act_1/campaigns` or `POST ad ACTIVE`. */
  writes() {
    const kinds: Record<string, string> = { campaigns: 'campaign', adsets: 'adset', ads: 'ad', adcreatives: 'creative' }
    return this.calls
      .filter((call) => call.method !== 'GET')
      .map((call) => (call.path.startsWith('act_') ? `create ${kinds[call.path.split('/')[1]!]}` : [call.method === 'DELETE' ? 'delete' : 'set', kinds[this.objects.get(call.path)?.kind ?? ''] ?? '?', call.method === 'POST' ? call.params.status : ''].join(' ').trim()))
  }

  /** What Meta would show and charge for: a chain in which all three are active. */
  running() {
    return [...this.objects.values()].filter((ad) => {
      const adSet = this.objects.get(ad.adset_id ?? '')
      return ad.kind === 'ads' && ad.status === 'ACTIVE' && adSet?.status === 'ACTIVE' && this.objects.get(adSet.campaign_id ?? '')?.status === 'ACTIVE'
    }).length
  }
}

// ---------------------------------------------------------------------- app

export async function setUp() {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})

  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec('PRAGMA foreign_keys = ON')
  const migrations = path.resolve(import.meta.dirname, '../src/worker/db/migrations')
  for (const file of readdirSync(migrations).filter((name) => name.endsWith('.sql')).sort()) sqlite.exec(readFileSync(path.join(migrations, file), 'utf8'))

  const insert = (table: string, row: Record<string, SQLInputValue>) => {
    const columns = Object.keys(row)
    sqlite.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(...Object.values(row))
  }
  const channel = (id: string, platform: string, isDemo: number) =>
    insert('channels', { id, platform, external_id: `x-${id}`, handle: id, display_name: `Page ${id}`, is_demo: isDemo, status: 'active', created_at: NOW, updated_at: NOW })
  channel('page', 'facebook', 0)
  channel('demo-page', 'facebook', 1)
  channel('insta', 'instagram', 0)

  const target = (id: string, channelId: string, externalId: string | null, status = 'published') => {
    insert('posts', { id: `post-${id}`, body: `Text of ${id}`, status, created_at: NOW, updated_at: NOW })
    insert('post_targets', { id, post_id: `post-${id}`, channel_id: channelId, status, external_id: externalId, published_at: status === 'published' ? NOW - DAY : null, updated_at: NOW })
  }
  target('real', 'page', '111_222')
  target('demo', 'demo-page', 'feed-1')
  target('ig', 'insta', '333')
  target('unsent', 'page', null, 'scheduled')
  target('no-id', 'page', null)

  const credentials = (externalId: string) => encryptJson({ userToken: TOKEN }, KEY, `ad_account:${externalId}`)
  const account = async (id: string, externalId: string, currency: string, isDemo = 0) =>
    insert('ad_accounts', { id, external_id: externalId, name: `Account ${id}`, currency, is_demo: isDemo, credentials: isDemo ? null : await credentials(externalId), created_at: NOW })
  await account('usd', 'act_1', 'USD')
  await account('jpy', 'act_2', 'JPY')
  await account('kwd', 'act_3', 'KWD')
  await account('demo-ads', 'act_demo', 'USD', 1)

  const env = { DB: fakeD1(sqlite), ENCRYPTION_KEY: KEY, META_APP_SECRET: 'app-secret' } as unknown as Env
  const meta = new FakeMeta()
  vi.stubGlobal('fetch', meta.fetch)

  const app = new Hono<AppEnv>()
  app.onError((error, c) => errorResponse(c, error))
  app.use(async (c, next) => {
    c.set('db', getDb(c.env))
    await next()
  })
  app.route('/api', adRoutes)

  const ctx = { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext
  const request = async <T = Ad>(method: string, url: string, json?: unknown) => {
    const response = await app.request(`/api${url}`, { method, headers: { 'Content-Type': 'application/json' }, body: json === undefined ? undefined : JSON.stringify(json) }, env, ctx)
    const body = response.status === 204 ? null : await response.json()
    return { status: response.status, body: body as T, error: (body as { error?: { code: string; message: string } } | null)?.error }
  }

  return {
    meta,
    request,
    sqlite,
    row: (id?: string) => sqlite.prepare(`SELECT * FROM ads ${id ? 'WHERE id = ?' : ''}`).get(...(id ? [id] : [])) as Record<string, string | number | null> | undefined,
    create: (input: Partial<CreateAdInput> = {}) => request('POST', '/ads', { ...adInput, ...input }),
    advance: (ms: number) => vi.setSystemTime(Date.now() + ms),
  }
}

/** 14 days at $12, so $168 in total. */
export const adInput: CreateAdInput = {
  adAccountId: 'usd',
  targetId: 'real',
  name: 'Winter tune-up',
  dailyBudget: 1200,
  startAt: NOW + DAY,
  endAt: NOW + 15 * DAY,
  audience: { countries: ['US', 'CA'], ageMin: 25, ageMax: 60 },
}
export const TOTAL = 16_800
