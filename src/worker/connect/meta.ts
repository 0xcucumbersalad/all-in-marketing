import { PlatformError } from '../platforms/errors'
import { GRAPH_VERSION, type GraphClient, graphClient, requestToken } from '../platforms/meta-graph'
import type { ConnectedAccount, OAuthProvider } from '../platforms/types'

const PAGE_PERMISSIONS = ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts']
const INSTAGRAM_PERMISSIONS = ['instagram_basic', 'instagram_content_publish']
const AD_PERMISSIONS = ['ads_management']

/** https://developers.facebook.com/docs/permissions/ */
export const META_PERMISSIONS = [
  ...PAGE_PERMISSIONS,
  ...INSTAGRAM_PERMISSIONS,
  ...AD_PERMISSIONS,
  // Without it Meta leaves out Pages that belong to a business portfolio, which most Pages with an ad account do.
  'business_management',
]

/** What a person has switched off, in words. */
const PURPOSES: [needed: string[], purpose: string][] = [
  [PAGE_PERMISSIONS, 'posting to Pages'],
  [INSTAGRAM_PERMISSIONS, 'posting to Instagram'],
  [AD_PERMISSIONS, 'managing ads'],
]

/** Page tasks that allow publishing. The PROFILE_PLUS names are what newer Pages use. */
const PUBLISHING_TASKS = ['CREATE_CONTENT', 'PROFILE_PLUS_CREATE_CONTENT', 'PROFILE_PLUS_FULL_CONTROL']
const CLOSED_AD_ACCOUNT = 101

interface PageNode {
  id: string
  name: string
  username?: string
  access_token?: string
  tasks?: string[]
  picture?: { data?: { url?: string } }
  instagram_business_account?: { id: string; username: string; name?: string; profile_picture_url?: string }
}

interface AdAccountNode {
  id: string
  name?: string
  currency: string
  account_status?: number
}

export const metaProvider: OAuthProvider = {
  id: 'meta',
  isConfigured: (env) => Boolean(env.META_APP_ID && env.META_APP_SECRET),

  // Meta documents PKCE only for OpenID sign-in, so the code challenge is not
  // sent. `state` and the app secret protect this exchange.
  authorizeUrl({ env, state, redirectUri }) {
    const url = new URL(`https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`)
    url.search = new URLSearchParams({
      client_id: env.META_APP_ID,
      redirect_uri: redirectUri,
      state,
      response_type: 'code',
      scope: META_PERMISSIONS.join(','),
      // Without this, Facebook never asks again for a permission that was once switched off.
      auth_type: 'rerequest',
    }).toString()
    return url.toString()
  },

  async exchange({ env, fetch, code, redirectUri }) {
    const app = { env, fetch, platform: 'Facebook' }
    const shortLived = await requestToken(app, { code, redirect_uri: redirectUri })
    // Page tokens read with a long-lived user token do not expire.
    const { access_token: userToken, expires_in } = await requestToken(app, {
      grant_type: 'fb_exchange_token',
      fb_exchange_token: shortLived.access_token,
    })
    const graph = graphClient({ ...app, token: userToken })

    const permissions = await graph.list<{ permission: string; status: string }>('me/permissions')
    const granted = new Set(permissions.filter((p) => p.status === 'granted').map((p) => p.permission))
    const allows = (needed: string[]) => needed.every((permission) => granted.has(permission))

    const [channels, adAccounts] = await Promise.all([
      allows(PAGE_PERMISSIONS) ? listChannels(graph, allows(INSTAGRAM_PERMISSIONS)) : [],
      allows(AD_PERMISSIONS) ? listAdAccounts(graph, { userToken }, expires_in ? Date.now() + expires_in * 1000 : null) : [],
    ])
    const accounts = [...channels, ...adAccounts]
    if (accounts.length === 0) throw nothingFound(PURPOSES.filter(([needed]) => !allows(needed)).map(([, purpose]) => purpose))
    return accounts
  },
}

async function listChannels(graph: GraphClient, withInstagram: boolean): Promise<ConnectedAccount[]> {
  const fields = ['id', 'name', 'username', 'access_token', 'tasks', 'picture.type(large){url}']
  if (withInstagram) fields.push('instagram_business_account{id,username,name,profile_picture_url}')
  const pages = await graph.list<PageNode>('me/accounts', { fields: fields.join(',') })
  return pages.flatMap((page) => {
    const canPublish = page.tasks?.some((task) => PUBLISHING_TASKS.includes(task))
    return page.access_token && canPublish ? toChannels(page, page.access_token) : []
  })
}

function toChannels(page: PageNode, pageToken: string): ConnectedAccount[] {
  const shared = { kind: 'channel', credentials: { pageToken }, tokenExpiresAt: null } as const
  const channels: ConnectedAccount[] = [
    {
      ...shared,
      platform: 'facebook',
      externalId: page.id,
      handle: page.username ?? page.name,
      displayName: page.name,
      avatarUrl: page.picture?.data?.url ?? null,
    },
  ]
  const instagram = page.instagram_business_account
  if (instagram) {
    channels.push({
      ...shared,
      platform: 'instagram',
      externalId: instagram.id,
      handle: instagram.username,
      displayName: instagram.name || instagram.username,
      avatarUrl: instagram.profile_picture_url ?? null,
    })
  }
  return channels
}

async function listAdAccounts(graph: GraphClient, credentials: { userToken: string }, tokenExpiresAt: number | null): Promise<ConnectedAccount[]> {
  const nodes = await graph.list<AdAccountNode>('me/adaccounts', { fields: 'id,name,currency,account_status' })
  return nodes
    .filter((node) => node.account_status !== CLOSED_AD_ACCOUNT)
    .map((node) => ({
      kind: 'ad_account',
      platform: 'meta_ads',
      externalId: node.id,
      handle: node.id,
      displayName: node.name || node.id,
      avatarUrl: null,
      credentials,
      tokenExpiresAt,
      currency: node.currency,
    }))
}

function nothingFound(switchedOff: string[]): PlatformError {
  if (switchedOff.length === 0) {
    return new PlatformError(
      'rejected',
      'This Facebook login has no Page it can post to and no ad account. Ask an admin of the Page to give you access to its content, then connect again.',
    )
  }
  const list = new Intl.ListFormat('en').format(switchedOff)
  return new PlatformError('auth', `Nothing was connected, because permission for ${list} was switched off on Facebook. Connect again and leave everything switched on.`)
}
