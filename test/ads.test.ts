import { createHmac } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Ad, AdAccount, BoostablePost } from '../src/shared/contract'
import { adInput, DAY, graphError, type MetaCall, NOW, setUp, TOKEN, TOTAL } from './ads-fixtures'

type Rig = Awaited<ReturnType<typeof setUp>>
let rig: Rig
beforeEach(async () => {
  rig = await setUp()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const created = (call: MetaCall, edge: string) => call.method === 'POST' && call.path.endsWith(`/${edge}`)
const sets = (call: MetaCall, id: unknown, status: string) => call.method === 'POST' && call.path === id && call.params.status === status
const refusal = () => graphError({ message: 'Invalid parameter', code: 100, error_user_title: 'Not allowed', error_user_msg: 'This post cannot be promoted' })

async function pausedAd(input = {}) {
  const { body, status } = await rig.create(input)
  expect(status).toBe(201)
  return body
}
async function runningAd() {
  const ad = await pausedAd()
  expect((await rig.request('POST', `/ads/${ad.id}/activate`, { confirmedTotal: TOTAL })).status).toBe(200)
  rig.meta.calls = []
  return ad
}

describe('lists', () => {
  it('offers published Facebook posts that Meta can identify, demo ones too', async () => {
    const { body } = await rig.request<BoostablePost[]>('GET', '/ads/boostable')
    expect(body.map((post) => post.targetId).sort()).toEqual(['demo', 'real'])
    expect(body.find((post) => post.targetId === 'real')).toMatchObject({ text: 'Text of real', publishedAt: NOW - DAY, channel: { id: 'page', isDemo: false } })
  })

  it('never returns credentials', async () => {
    await pausedAd()
    const accounts = await rig.request<AdAccount[]>('GET', '/ads/accounts')
    expect(accounts.body).toHaveLength(4)
    const ads = await rig.request('GET', '/ads')
    expect(JSON.stringify([accounts.body, ads.body])).not.toContain('credentials')
  })
})

describe('disconnecting an ad account', () => {
  const stored = () => rig.sqlite.prepare("SELECT credentials FROM ad_accounts WHERE id = 'usd'").get() as { credentials: string | null }

  it('deletes the sign-in, takes it off the list and keeps its ads', async () => {
    await pausedAd()
    expect((await rig.request('DELETE', '/ads/accounts/usd')).status).toBe(204)
    expect(stored().credentials).toBeNull()
    expect((await rig.request<AdAccount[]>('GET', '/ads/accounts')).body.map((account) => account.id)).not.toContain('usd')
    expect((await rig.request<Ad[]>('GET', '/ads')).body).toHaveLength(1)
  })

  it('is refused while an ad is running, which could then not be paused', async () => {
    const ad = await pausedAd()
    await rig.request('POST', `/ads/${ad.id}/activate`, { confirmedTotal: TOTAL })
    expect(await rig.request('DELETE', '/ads/accounts/usd')).toMatchObject({ status: 409, error: { code: 'ads_running' } })
    expect(stored().credentials).not.toBeNull()
  })
})

describe('an ad that could run without us knowing', () => {
  const find = (kind: string) => [...rig.meta.objects.values()].find((object) => object.kind === kind)!
  /** The answer about the ad set is lost, and Meta stays out of reach after it. */
  const startIntoOutage = (id: string) => {
    let outage = false
    rig.meta.intercept = (call) => {
      if (outage) return 'timeout'
      if (rig.meta.objects.get(call.path)?.kind !== 'adsets' || call.params.status !== 'ACTIVE') return undefined
      rig.meta.respond(call)
      outage = true
      return 'timeout'
    }
    return rig.request('POST', `/ads/${id}/activate`, { confirmedTotal: TOTAL })
  }

  it('is not shown as paused when its campaign was already switched on in Ads Manager', async () => {
    const ad = await pausedAd()
    find('campaigns').status = 'ACTIVE'
    expect((await startIntoOutage(ad.id)).error).toMatchObject({ code: 'not_paused' })
    expect(rig.meta.running()).toBe(1)
    expect(rig.row()).toMatchObject({ status: 'active' })
  })

  it('keeps its ad account connected while Meta could still approve it', async () => {
    const ad = await runningAd()
    find('ads').effective_status = 'DISAPPROVED'
    rig.advance(6 * 60_000)
    await rig.request('GET', '/ads')
    expect(rig.row()!.status).toBe('failed')
    expect((await rig.request('DELETE', '/ads/accounts/usd')).error).toMatchObject({ code: 'ads_running' })
    expect((await rig.request('DELETE', `/ads/${ad.id}`)).status).toBe(204)
    expect((await rig.request('DELETE', '/ads/accounts/usd')).status).toBe(204)
  })
})

describe('creating', () => {
  it('makes a campaign, ad set, creative and ad, all paused', async () => {
    const ad = await pausedAd()
    expect(ad.status).toBe('paused')
    expect(rig.meta.writes()).toEqual(['create campaign', 'create adset', 'create creative', 'create ad'])
    const statuses = rig.meta.calls.filter((call) => call.method === 'POST' && !created(call, 'adcreatives')).map((call) => call.params.status)
    expect(statuses).toEqual(['PAUSED', 'PAUSED', 'PAUSED'])
    expect(rig.meta.running()).toBe(0)
    expect(rig.row()).toMatchObject({ status: 'paused', campaign_id: '1000', ad_set_id: '1001', creative_id: '1002', external_ad_id: '1003' })
  })

  it('sends every field Meta requires for post engagement', async () => {
    await pausedAd()
    const [campaign, adSet, creative, ad] = rig.meta.calls.filter((call) => call.method === 'POST').map((call) => call.params)
    expect(campaign).toMatchObject({ objective: 'OUTCOME_ENGAGEMENT', special_ad_categories: '[]', is_adset_budget_sharing_enabled: 'false', spend_cap: String(TOTAL) })
    expect(adSet).toMatchObject({
      campaign_id: '1000',
      daily_budget: '1200',
      billing_event: 'IMPRESSIONS',
      optimization_goal: 'POST_ENGAGEMENT',
      destination_type: 'ON_POST',
      bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
      start_time: String((NOW + DAY) / 1000),
      end_time: String((NOW + 15 * DAY) / 1000),
    })
    expect(JSON.parse(adSet!.targeting!)).toEqual({
      geo_locations: { countries: ['US', 'CA'] },
      age_min: 25,
      age_max: 60,
      publisher_platforms: ['facebook'],
      targeting_automation: { advantage_audience: 0 },
    })
    expect(creative).toMatchObject({ object_story_id: '111_222' })
    expect(ad).toMatchObject({ adset_id: '1001', creative: '{"creative_id":"1002"}' })
  })

  it('keeps the token in the header and proves the app secret', async () => {
    await pausedAd()
    const proof = createHmac('sha256', 'app-secret').update(TOKEN).digest('hex')
    for (const call of rig.meta.calls) {
      expect(call.url).toMatch(/^https:\/\/graph\.facebook\.com\/v27\.0\//)
      expect(call.url).not.toContain(TOKEN)
      expect(Object.values(call.params)).not.toContain(TOKEN)
      expect(call.headers.get('Authorization')).toBe(`Bearer ${TOKEN}`)
      expect(call.params.appsecret_proof).toBe(proof)
    }
  })

  it('caps a small total with a budget for the whole run, since Meta has a smallest campaign cap', async () => {
    await pausedAd({ dailyBudget: 500, endAt: NOW + 4 * DAY })
    const [campaign, adSet] = rig.meta.calls.filter((call) => call.method === 'POST').map((call) => call.params)
    expect(campaign).not.toHaveProperty('spend_cap')
    expect(adSet).toMatchObject({ lifetime_budget: '1500' })
    expect(adSet).not.toHaveProperty('daily_budget')
  })

  it.each([
    ['campaigns', []],
    ['adsets', ['delete campaign']],
    ['adcreatives', ['delete campaign']],
    ['ads', ['delete campaign']],
  ])('cleans up when Meta refuses at %s', async (edge, cleanup) => {
    rig.meta.intercept = (call) => (created(call, edge) ? refusal() : undefined)
    const { status, error } = await rig.create()
    expect(status).toBe(422)
    expect(error?.message).toBe('Meta refused this. Not allowed. This post cannot be promoted.')
    expect(rig.meta.writes().filter((write) => !write.startsWith('create'))).toEqual(cleanup)
    expect(rig.meta.running()).toBe(0)
    expect(rig.row()).toMatchObject({ status: 'failed', error_message: error!.message, campaign_id: null, ad_set_id: null, external_ad_id: null })
  })

  it('keeps the campaign id when cleaning up fails too, so that deleting the ad can finish it', async () => {
    rig.meta.intercept = (call) => (created(call, 'adsets') ? refusal() : call.method === 'DELETE' ? graphError({ code: 2 }, 500) : undefined)
    await rig.create()
    const row = rig.row()!
    expect(row).toMatchObject({ status: 'failed', campaign_id: '1000' })
    expect(row.error_message).toContain('A paused campaign is still in Meta Ads Manager.')

    rig.meta.intercept = () => undefined
    expect((await rig.request('DELETE', `/ads/${row.id}`)).status).toBe(204)
    expect(rig.meta.objects.get('1000')?.status).toBe('DELETED')
    expect(rig.row()).toBeUndefined()
  })

  it('repeats a create that got no answer with the same key, and gets the same object', async () => {
    let lost = false
    rig.meta.intercept = (call) => {
      if (lost || !created(call, 'campaigns')) return undefined
      lost = true
      rig.meta.respond(call)
      return 'timeout'
    }
    await pausedAd()
    const keys = rig.meta.calls.filter((call) => created(call, 'campaigns')).map((call) => call.headers.get('X-Client-Idempotent-Key'))
    expect(keys).toHaveLength(2)
    expect(new Set(keys).size).toBe(1)
    expect([...rig.meta.objects.values()].filter((object) => object.kind === 'campaigns')).toHaveLength(1)
  })

  it('records how far it got before each next step, and reports a dead job as failed', async () => {
    const seen: unknown[] = []
    rig.meta.intercept = (call) => {
      if (call.method !== 'POST') return undefined
      const { status, campaign_id, ad_set_id, creative_id } = rig.row()!
      seen.push([status, campaign_id, ad_set_id, creative_id])
      return undefined
    }
    const ad = await pausedAd()
    expect(seen).toEqual([
      ['creating', null, null, null],
      ['creating', '1000', null, null],
      ['creating', '1000', '1001', null],
      ['creating', '1000', '1001', '1002'],
    ])

    // As it would be if the Worker had died after the ad set.
    rig.sqlite.exec(`UPDATE ads SET status = 'creating', creative_id = NULL, external_ad_id = NULL`)
    expect((await rig.request<Ad[]>('GET', '/ads')).body[0]!.status).toBe('creating')
    expect((await rig.request('DELETE', `/ads/${ad.id}`)).status).toBe(409)
    rig.advance(6 * 60_000)
    expect((await rig.request<Ad[]>('GET', '/ads')).body[0]).toMatchObject({ status: 'failed', errorMessage: expect.stringContaining('Nothing is running') })
  })

  it('stops and cleans up when the ad was given up on while it was being made', async () => {
    rig.meta.intercept = (call) => {
      if (created(call, 'adsets')) rig.sqlite.exec('DELETE FROM ads')
      return undefined
    }
    expect((await rig.create()).status).toBe(409)
    expect(rig.meta.writes()).toEqual(['create campaign', 'create adset', 'delete campaign'])
  })
})

describe('budgets and currencies', () => {
  it('names the smallest budget when it is too low, before making anything', async () => {
    const { status, error } = await rig.create({ dailyBudget: 99 })
    expect(status).toBe(422)
    expect(error).toEqual({ code: 'budget_too_low', message: 'Meta needs a budget of at least $1.00 a day for this ad account. Raise the daily budget and try again.' })
    expect(rig.meta.writes()).toEqual([])
    expect(rig.row()).toBeUndefined()
  })

  it('explains a budget that Meta itself finds too low', async () => {
    rig.meta.intercept = (call) => (created(call, 'adsets') ? graphError({ message: 'Invalid parameter', code: 100, error_subcode: 1885272, error_user_msg: 'It must be at least $5.00.' }) : undefined)
    expect((await rig.create()).error?.message).toBe('Meta says the budget is too low. It must be at least $5.00. Raise the daily budget and try again.')
  })

  it('sends yen as whole yen and names amounts without decimals', async () => {
    rig.meta.account = { account_status: 1, currency: 'JPY', min_daily_budget: 160, min_campaign_group_spend_cap: '15000' }
    expect((await rig.create({ adAccountId: 'jpy', dailyBudget: 159 })).error?.message).toContain('at least ¥160 a day')
    const ad = await pausedAd({ adAccountId: 'jpy', dailyBudget: 1500 })
    expect(rig.meta.calls.find((call) => created(call, 'adsets'))!.params.daily_budget).toBe('1500')
    expect((await rig.request('POST', `/ads/${ad.id}/activate`, { confirmedTotal: 1 })).error?.message).toContain('¥21,000')
  })

  it('refuses a currency Meta does not list, before asking Meta for anything', async () => {
    const { error } = await rig.create({ adAccountId: 'kwd' })
    expect(error?.code).toBe('currency_unsupported')
    expect(rig.meta.calls).toEqual([])
  })

  it('refuses when Meta has the account in another currency, or has blocked it', async () => {
    rig.meta.account = { ...rig.meta.account, currency: 'EUR' }
    expect((await rig.create()).error?.code).toBe('currency_changed')
    rig.meta.account = { ...rig.meta.account, currency: 'USD', account_status: 3 }
    expect((await rig.create()).error?.message).toContain('unpaid balance')
    expect(rig.meta.writes()).toEqual([])
  })
})

describe('demo and real', () => {
  it('does not mix them', async () => {
    expect((await rig.create({ targetId: 'demo' })).error).toMatchObject({ code: 'demo_mismatch', message: expect.stringContaining('demo ad account') })
    expect((await rig.create({ adAccountId: 'demo-ads' })).error).toMatchObject({ code: 'demo_mismatch', message: expect.stringContaining('real post') })
    expect(rig.meta.calls).toEqual([])
    expect(rig.row()).toBeUndefined()
  })

  it('refuses posts that cannot be promoted', async () => {
    for (const targetId of ['ig', 'unsent', 'no-id', 'gone']) expect((await rig.create({ targetId })).status).toBe(422)
    expect(rig.meta.calls).toEqual([])
  })

  it('runs a demo ad through its whole life without calling anyone', async () => {
    const ad = await pausedAd({ adAccountId: 'demo-ads', targetId: 'demo' })
    const step = async (path: string, body = {}) => (await rig.request('POST', `/ads/${ad.id}/${path}`, body)).body.status
    expect(ad.status).toBe('paused')
    expect(await step('activate', { confirmedTotal: TOTAL })).toBe('active')
    expect((await rig.request('DELETE', `/ads/${ad.id}`)).status).toBe(409)
    rig.advance(10 * 60_000)
    expect((await rig.request<Ad[]>('GET', '/ads')).body[0]!.status).toBe('active')
    expect(await step('pause')).toBe('paused')
    expect((await rig.request('DELETE', `/ads/${ad.id}`)).status).toBe(204)
    expect(rig.meta.calls).toEqual([])
  })
})

describe('activating', () => {
  it('starts the campaign last, so nothing runs until every step has worked', async () => {
    const ad = await pausedAd()
    rig.meta.calls = []
    const runningBefore: number[] = []
    rig.meta.intercept = (call) => {
      if (call.method === 'POST') runningBefore.push(rig.meta.running())
      return undefined
    }
    const { status, body } = await rig.request('POST', `/ads/${ad.id}/activate`, { confirmedTotal: TOTAL })
    expect([status, body.status]).toEqual([200, 'active'])
    expect(rig.meta.writes()).toEqual(['set ad ACTIVE', 'set adset ACTIVE', 'set campaign ACTIVE'])
    expect(runningBefore).toEqual([0, 0, 0])
    expect(rig.meta.running()).toBe(1)
  })

  it('refuses a total that is not the one on record', async () => {
    const ad = await pausedAd()
    rig.meta.calls = []
    const { status, error } = await rig.request('POST', `/ads/${ad.id}/activate`, { confirmedTotal: TOTAL - 1 })
    expect(status).toBe(409)
    expect(error).toEqual({ code: 'total_changed', message: 'The numbers changed: this ad can now spend up to $168.00. Check it and confirm again.' })
    expect(rig.meta.calls).toEqual([])
  })

  it('refuses when the budget was raised in Ads Manager', async () => {
    const ad = await pausedAd()
    rig.meta.objects.get('1001')!.daily_budget = '120000'
    expect((await rig.request('POST', `/ads/${ad.id}/activate`, { confirmedTotal: TOTAL })).error?.code).toBe('changed_at_meta')
    expect(rig.meta.running()).toBe(0)
    expect(rig.row()!.status).toBe('paused')
  })

  it('refuses after the end time, but not after the start time', async () => {
    const ad = await pausedAd()
    rig.advance(15 * DAY)
    expect((await rig.request('POST', `/ads/${ad.id}/activate`, { confirmedTotal: TOTAL })).error?.code).toBe('ended')
    vi.setSystemTime(NOW + 3 * DAY)
    expect((await rig.request('POST', `/ads/${ad.id}/activate`, { confirmedTotal: TOTAL })).status).toBe(200)
  })

  it.each([['1003'], ['1001'], ['1000']])('goes back to paused when starting %s is refused', async (id) => {
    const ad = await pausedAd()
    rig.meta.calls = []
    rig.meta.intercept = (call) => (sets(call, id, 'ACTIVE') ? refusal() : undefined)
    const { status, error } = await rig.request('POST', `/ads/${ad.id}/activate`, { confirmedTotal: TOTAL })
    expect(status).toBe(422)
    expect(error?.message).toContain('This post cannot be promoted')
    expect(rig.meta.writes().filter((write) => write.endsWith('PAUSED'))).toEqual(['set campaign PAUSED', 'set adset PAUSED', 'set ad PAUSED'])
    expect(['1000', '1001', '1003'].map((one) => rig.meta.objects.get(one)!.status)).toEqual(['PAUSED', 'PAUSED', 'PAUSED'])
    expect(rig.row()).toMatchObject({ status: 'paused', error_message: error!.message })
  })

  it('stops the ad when the last answer is lost, even though Meta did start it', async () => {
    const ad = await pausedAd()
    rig.meta.intercept = (call) => {
      if (!sets(call, '1000', 'ACTIVE')) return undefined
      rig.meta.respond(call)
      expect(rig.meta.running()).toBe(1)
      return 'timeout'
    }
    expect((await rig.request('POST', `/ads/${ad.id}/activate`, { confirmedTotal: TOTAL })).status).toBe(502)
    expect(rig.meta.running()).toBe(0)
    expect(rig.row()!.status).toBe('paused')
  })

  it('says the ad may be running when Meta confirms neither the start nor the pause', async () => {
    const ad = await pausedAd()
    rig.meta.intercept = (call) => {
      if (sets(call, '1000', 'ACTIVE')) rig.meta.respond(call)
      return rig.meta.running() ? 'timeout' : undefined
    }
    const { status, error } = await rig.request('POST', `/ads/${ad.id}/activate`, { confirmedTotal: TOTAL })
    expect(status).toBe(502)
    expect(error?.message).toContain('may still be running')
    expect(rig.row()).toMatchObject({ status: 'active', error_message: error!.message })
  })

  it('starts once when asked twice at the same moment', async () => {
    const ad = await pausedAd()
    rig.meta.calls = []
    const start = () => rig.request('POST', `/ads/${ad.id}/activate`, { confirmedTotal: TOTAL })
    const results = await Promise.all([start(), start()])
    expect(results.map((result) => result.status).sort()).toEqual([200, 409])
    expect(rig.meta.writes()).toEqual(['set ad ACTIVE', 'set adset ACTIVE', 'set campaign ACTIVE'])
    expect((await start()).error?.message).toBe('This ad is already running.')
  })

  it('lets a pause win over a start that is still under way', async () => {
    const ad = await pausedAd()
    let paused = false
    rig.meta.intercept = async (call) => {
      if (paused || !sets(call, '1000', 'ACTIVE')) return undefined
      paused = true
      rig.advance(1)
      expect((await rig.request('POST', `/ads/${ad.id}/pause`)).status).toBe(200)
      return undefined
    }
    expect((await rig.request('POST', `/ads/${ad.id}/activate`, { confirmedTotal: TOTAL })).error?.code).toBe('paused_meanwhile')
    expect(rig.meta.running()).toBe(0)
    expect(rig.row()!.status).toBe('paused')
  })

  it('gives way to a pause that has reached Meta but is not on record yet', async () => {
    const ad = await pausedAd()
    let pausing: Promise<unknown> | undefined
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    rig.meta.intercept = async (call) => {
      if (sets(call, '1000', 'ACTIVE') && !pausing) {
        // Pause gets as far as the campaign and then hangs, while the start carries on.
        await new Promise<void>((reached) => {
          rig.meta.intercept = async (next) => {
            if (sets(next, '1001', 'PAUSED') || sets(next, '1003', 'PAUSED')) {
              reached()
              await held
            }
            return undefined
          }
          pausing = rig.request('POST', `/ads/${ad.id}/pause`)
        })
        rig.meta.intercept = () => undefined
      }
      return undefined
    }
    expect((await rig.request('POST', `/ads/${ad.id}/activate`, { confirmedTotal: TOTAL })).error?.code).toBe('paused_meanwhile')
    expect(rig.meta.running()).toBe(0)
    release()
    await pausing
    expect(rig.row()!.status).toBe('paused')
  })

  it('refuses an expired sign-in without calling Meta', async () => {
    const ad = await pausedAd()
    rig.sqlite.exec(`UPDATE ad_accounts SET token_expires_at = ${NOW - 1}`)
    rig.meta.calls = []
    expect((await rig.request('POST', `/ads/${ad.id}/activate`, { confirmedTotal: TOTAL })).error?.message).toContain('Connect Facebook again')
    expect(rig.meta.calls).toEqual([])
    expect(rig.row()!.status).toBe('paused')
  })
})

describe('pausing', () => {
  it('pauses the campaign first', async () => {
    const ad = await runningAd()
    expect((await rig.request('POST', `/ads/${ad.id}/pause`)).body.status).toBe('paused')
    expect(rig.meta.writes()[0]).toBe('set campaign PAUSED')
    expect(rig.meta.running()).toBe(0)
  })

  it.each(['paused', 'failed', 'ended'])('still asks Meta when our record says %s', async (status) => {
    const ad = await runningAd()
    rig.sqlite.exec(`UPDATE ads SET status = '${status}'`)
    expect((await rig.request('POST', `/ads/${ad.id}/pause`)).body.status).toBe(status)
    expect(rig.meta.running()).toBe(0)
  })

  it('counts any paused level as stopped, and admits it when none is', async () => {
    const ad = await runningAd()
    rig.meta.intercept = (call) => (call.path === '1000' ? graphError({ code: 2 }, 500) : undefined)
    expect((await rig.request('POST', `/ads/${ad.id}/pause`)).body.status).toBe('paused')
    expect(rig.meta.running()).toBe(0)
  })

  it('does not claim a pause that Meta did not confirm', async () => {
    const ad = await runningAd()
    rig.meta.intercept = () => 'timeout'
    const { status, error } = await rig.request('POST', `/ads/${ad.id}/pause`)
    expect(status).toBe(502)
    expect(error?.message).toContain('may still be running')
    expect(rig.row()!.status).toBe('active')
  })

  it('accepts a campaign that was deleted in Ads Manager as stopped', async () => {
    const ad = await runningAd()
    rig.meta.objects.get('1000')!.status = 'DELETED'
    rig.meta.intercept = (call) => (call.method === 'POST' ? graphError({ message: 'Deleted', code: 100, error_subcode: 1487566 }) : undefined)
    expect((await rig.request('POST', `/ads/${ad.id}/pause`)).body.status).toBe('paused')
  })
})

describe('deleting', () => {
  it('refuses a running ad and removes a paused one from Meta', async () => {
    const ad = await runningAd()
    expect((await rig.request('DELETE', `/ads/${ad.id}`)).error?.code).toBe('running')
    await rig.request('POST', `/ads/${ad.id}/pause`)
    expect((await rig.request('DELETE', `/ads/${ad.id}`)).status).toBe(204)
    expect(rig.meta.objects.get('1000')!.status).toBe('DELETED')
    expect(rig.row()).toBeUndefined()
  })

  it('keeps the ad as it was when Meta cannot be reached', async () => {
    const ad = await pausedAd()
    rig.meta.intercept = () => 'timeout'
    expect((await rig.request('DELETE', `/ads/${ad.id}`)).status).toBe(502)
    expect(rig.row()).toMatchObject({ status: 'paused', error_message: null })
  })

  it('cannot be started while it is being deleted', async () => {
    const ad = await pausedAd()
    let start: Awaited<ReturnType<Rig['request']>> | undefined
    rig.meta.intercept = async (call) => {
      if (call.method === 'DELETE') start = await rig.request('POST', `/ads/${ad.id}/activate`, { confirmedTotal: TOTAL })
      return undefined
    }
    expect((await rig.request('DELETE', `/ads/${ad.id}`)).status).toBe(204)
    expect(start?.status).toBe(409)
  })
})

describe('refreshing', () => {
  const list = async () => (await rig.request<Ad[]>('GET', '/ads')).body[0]!

  it('reports and saves an ad past its end as ended', async () => {
    await runningAd()
    rig.advance(16 * DAY)
    expect((await list()).status).toBe('ended')
    expect(rig.row()!.status).toBe('ended')
    expect(rig.meta.calls).toEqual([])
  })

  it('asks Meta at most once in 5 minutes', async () => {
    await runningAd()
    await list()
    expect(rig.meta.calls).toHaveLength(0)
    rig.advance(5 * 60_000 + 1_000)
    await Promise.all([list(), list()])
    await list()
    expect(rig.meta.calls).toHaveLength(1)
  })

  it('follows what happened in Ads Manager', async () => {
    await pausedAd()
    const after = async (change: () => void) => {
      change()
      rig.advance(6 * 60_000)
      const { status, errorMessage } = await list()
      return [status, errorMessage]
    }
    const set = (id: string, fields: Record<string, string>) => () => void Object.assign(rig.meta.objects.get(id)!, fields)
    expect(await after(set('1000', { status: 'ACTIVE' }))).toEqual(['paused', null])
    set('1001', { status: 'ACTIVE' })()
    expect(await after(set('1003', { status: 'ACTIVE', effective_status: 'PENDING_REVIEW' }))).toEqual(['active', null])
    expect(await after(set('1003', { effective_status: 'DISAPPROVED' }))).toEqual(['failed', expect.stringContaining('did not approve')])
    expect(await after(set('1003', { effective_status: 'ACTIVE' }))).toEqual(['active', null])
    expect(await after(set('1000', { status: 'DELETED' }))).toEqual(['ended', expect.stringContaining('removed')])
  })

  it('shows what we know when Meta is down, and does not ask again on every load', async () => {
    await runningAd()
    rig.advance(6 * 60_000)
    rig.meta.intercept = () => 'timeout'
    expect((await list()).status).toBe('active')
    expect((await list()).status).toBe('active')
    expect(rig.meta.calls).toHaveLength(1)
  })

  it('does not overwrite a pause made while Meta was answering', async () => {
    const ad = await runningAd()
    rig.advance(6 * 60_000)
    rig.meta.intercept = async (call) => {
      if (call.method !== 'GET') return undefined
      const stale = rig.meta.respond(call)
      rig.advance(1)
      await rig.request('POST', `/ads/${ad.id}/pause`)
      return stale
    }
    expect((await list()).status).toBe('paused')
  })
})

it('does not put the token or Meta’s message about it in an error or a log', async () => {
  rig.meta.intercept = () => graphError({ message: `Malformed access token ${TOKEN}`, code: 190 }, 401)
  const { status, error } = await rig.create()
  expect(status).toBe(409)
  expect(error?.message).toContain('Connect Facebook again')
  expect(JSON.stringify([error, vi.mocked(console.warn).mock.calls])).not.toContain(TOKEN)
})

it('rejects a run shorter than a day and dates that have passed', async () => {
  expect((await rig.create({ endAt: adInput.startAt + DAY - 1 })).status).toBe(422)
  expect((await rig.create({ startAt: NOW - 3 * DAY, endAt: NOW + DAY })).error?.code).toBe('in_the_past')
  expect((await rig.create({ startAt: NOW - 3 * DAY, endAt: NOW - DAY })).error?.code).toBe('in_the_past')
})
