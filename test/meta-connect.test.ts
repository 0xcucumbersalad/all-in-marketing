import { describe, expect, it, vi } from 'vitest'
import { metaProvider } from '../src/worker/connect/meta'
import { type Call, env, failure, fakeGraph, graphError } from './meta-fake'

vi.spyOn(console, 'warn').mockImplementation(() => {})

const ALL = ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'instagram_basic', 'instagram_content_publish', 'ads_management', 'business_management']

const PAGES = [
  {
    id: '10',
    name: 'Northside Cycles',
    username: 'northside',
    access_token: 'page-10',
    tasks: ['ADVERTISE', 'CREATE_CONTENT'],
    picture: { data: { url: 'https://img/10' } },
    instagram_business_account: { id: '17', username: 'northsidecycles', name: 'Northside', profile_picture_url: 'https://img/17' },
  },
  { id: '11', name: 'Only ads', access_token: 'page-11', tasks: ['ADVERTISE', 'ANALYZE'], instagram_business_account: { id: '18', username: 'nope' } },
  { id: '12', name: 'New style', access_token: 'page-12', tasks: ['PROFILE_PLUS_CREATE_CONTENT'] },
]

function meta({ granted = ALL, expires = 5_184_000 as number | null } = {}) {
  return fakeGraph(({ path, params }: Call) => {
    if (path === 'oauth/access_token') {
      return params.grant_type === 'fb_exchange_token' ? { access_token: 'long', expires_in: expires ?? undefined } : { access_token: 'short', expires_in: 3600 }
    }
    if (path === 'me/permissions') return { data: ALL.map((permission) => ({ permission, status: granted.includes(permission) ? 'granted' : 'declined' })) }
    if (path === 'me/accounts') {
      // Like Meta, returns only the fields that were asked for.
      const pages = PAGES.map(({ instagram_business_account, ...page }) =>
        params.fields!.includes('instagram_business_account') ? { ...page, instagram_business_account } : page,
      )
      const index = Number(params.after ?? 0)
      return { data: pages.slice(index, index + 1), paging: index + 1 < pages.length ? { next: `https://graph.facebook.com/x?after=${index + 1}` } : {} }
    }
    if (path === 'me/adaccounts') {
      return { data: [{ id: 'act_5', name: 'Shop ads', currency: 'BRL', account_status: 1 }, { id: 'act_6', currency: 'USD', account_status: 101 }] }
    }
    return graphError({ code: 100 })
  })
}

const exchange = (graph: ReturnType<typeof fakeGraph>) =>
  metaProvider.exchange({ env, fetch: graph.fetch, code: 'the-code', codeVerifier: 'v', redirectUri: 'https://runsheet.example/cb' })

describe('metaProvider', () => {
  it('asks for exactly the permissions it uses', () => {
    const url = new URL(metaProvider.authorizeUrl({ env, state: 's1', codeChallenge: 'c', redirectUri: 'https://runsheet.example/cb' }))
    expect(url.origin + url.pathname).toBe('https://www.facebook.com/v27.0/dialog/oauth')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'app-1',
      redirect_uri: 'https://runsheet.example/cb',
      state: 's1',
      response_type: 'code',
      scope: ALL.join(','),
      auth_type: 'rerequest',
    })
  })

  it('trades the code for a long-lived token and lists everything across pages', async () => {
    const graph = meta()
    const before = Date.now()
    const accounts = await exchange(graph)

    expect(graph.calls[0]!.params).toMatchObject({ code: 'the-code', redirect_uri: 'https://runsheet.example/cb' })
    expect(graph.calls[1]!.params).toMatchObject({ grant_type: 'fb_exchange_token', fb_exchange_token: 'short' })
    expect(graph.calls.slice(2).every((call) => call.headers.get('authorization') === 'Bearer long')).toBe(true)

    expect(accounts.map((a) => [a.platform, a.kind, a.externalId, a.credentials])).toEqual([
      ['facebook', 'channel', '10', { pageToken: 'page-10' }],
      ['instagram', 'channel', '17', { pageToken: 'page-10' }],
      ['facebook', 'channel', '12', { pageToken: 'page-12' }],
      ['meta_ads', 'ad_account', 'act_5', { userToken: 'long' }],
    ])
    expect(accounts[0]).toMatchObject({ handle: 'northside', displayName: 'Northside Cycles', avatarUrl: 'https://img/10', tokenExpiresAt: null })
    expect(accounts[1]).toMatchObject({ handle: 'northsidecycles', displayName: 'Northside', avatarUrl: 'https://img/17' })
    expect(accounts[3]).toMatchObject({ currency: 'BRL', displayName: 'Shop ads' })
    expect(accounts[3]!.tokenExpiresAt).toBeGreaterThanOrEqual(before + 5_184_000_000)
  })

  it('leaves out what the person switched off, and does not ask Meta for it', async () => {
    const graph = meta({ granted: ALL.filter((p) => p !== 'instagram_content_publish' && p !== 'ads_management') })
    expect((await exchange(graph)).map((a) => a.externalId)).toEqual(['10', '12'])
    expect(graph.sent()).not.toContain('GET me/adaccounts')
    expect(graph.calls.find((call) => call.path === 'me/accounts')!.params.fields).not.toContain('instagram')
  })

  it('says which permission is missing when nothing is left', async () => {
    const error = await failure(exchange(meta({ granted: [] })))
    expect(error.message).toContain('posting to Pages, posting to Instagram, and managing ads was switched off')
  })

  it('stores no expiry when Meta gives none', async () => {
    const accounts = await exchange(meta({ expires: null }))
    expect(accounts.at(-1)).toMatchObject({ kind: 'ad_account', tokenExpiresAt: null })
  })
})
