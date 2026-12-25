import { HttpError, log } from '../lib/http'

// A small client for Meta's Graph API, for ads only.

/** Current since 4 November 2026. Before raising it, read the changelog: new versions switch features on by default. */
export const GRAPH_VERSION = 'v27.0'
const BASE = `https://graph.facebook.com/${GRAPH_VERSION}`

export type MetaErrorReason = 'auth' | 'permission' | 'rate_limited' | 'missing' | 'rejected' | 'unavailable'

const STATUS = { auth: 409, permission: 422, rate_limited: 429, missing: 422, rejected: 422, unavailable: 502 } as const

/** Meta said no, or said nothing. `message` is shown to the person. */
export class MetaError extends HttpError {
  constructor(
    readonly reason: MetaErrorReason,
    message: string,
    /** True when the request may have gone through all the same. */
    readonly unclear = false,
  ) {
    super(STATUS[reason], `meta_${reason}`, message)
    this.name = 'MetaError'
  }
}

type Params = Record<string, string | number | boolean | object>

export interface Graph {
  get<T>(id: string, fields: string, timeoutMs?: number): Promise<T>
  /** Returns the new object's id. `key` makes a repeat return the first object instead of a second one. */
  create(path: string, params: Params, key: string): Promise<string>
  update(id: string, params: Params): Promise<void>
  remove(id: string): Promise<void>
}

export async function openGraph(options: { token: string; appSecret: string; fetch: typeof fetch }): Promise<Graph> {
  const { token, appSecret, fetch: fetcher } = options
  const proof = await appSecretProof(token, appSecret)

  async function call(method: 'GET' | 'POST' | 'DELETE', path: string, params: Params, extra: { headers?: Record<string, string>; timeoutMs?: number } = {}): Promise<unknown> {
    const fields = new URLSearchParams({ appsecret_proof: proof })
    for (const [name, value] of Object.entries(params)) fields.set(name, typeof value === 'object' ? JSON.stringify(value) : String(value))

    let response: Response
    let body: unknown
    try {
      response = await fetcher(method === 'POST' ? `${BASE}/${path}` : `${BASE}/${path}?${fields}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...extra.headers },
        body: method === 'POST' ? fields : undefined,
        // The token travels in this request, so never follow it to another host.
        redirect: 'manual',
        signal: AbortSignal.timeout(extra.timeoutMs ?? 20_000),
      })
      body = await response.json()
    } catch {
      throw new MetaError('unavailable', 'Meta could not be reached, or did not answer in time. Try again in a few minutes.', true)
    }
    if (response.ok && !hasError(body)) return body
    throw toMetaError(response.status, body, `${method} ${path}`)
  }

  const confirm = async (request: Promise<unknown>) => {
    if ((await request as { success?: boolean } | null)?.success !== true) {
      throw new MetaError('unavailable', 'Meta did not confirm the change. Try again in a few minutes.', true)
    }
  }

  return {
    get: async <T>(id: string, fields: string, timeoutMs?: number) => (await call('GET', id, { fields }, { timeoutMs })) as T,
    async create(path, params, key) {
      return retryUnclear(async () => {
        const made = (await call('POST', path, params, { headers: { 'X-Client-Idempotent-Key': key } })) as { id?: unknown } | null
        if (typeof made?.id === 'string' && /^\d+$/.test(made.id)) return made.id
        throw new MetaError('unavailable', 'Meta did not say what it created. Try again in a few minutes.', true)
      })
    },
    update: (id, params) => confirm(call('POST', id, params)),
    remove: (id) => confirm(call('DELETE', id, {})),
  }
}

/** Only for requests that are safe to send twice. */
export async function retryUnclear<T>(request: () => Promise<T>): Promise<T> {
  try {
    return await request()
  } catch (error) {
    if (!(error instanceof MetaError && error.unclear)) throw error
    return request()
  }
}

async function appSecretProof(token: string, appSecret: string): Promise<string> {
  const bytes = (text: string) => new TextEncoder().encode(text)
  const key = await crypto.subtle.importKey('raw', bytes(appSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, bytes(token)))
  return Array.from(signature, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

// ------------------------------------------------------------------- errors

interface GraphErrorBody {
  message?: string
  code?: number
  error_subcode?: number
  is_transient?: boolean
  error_user_title?: string
  error_user_msg?: string
  fbtrace_id?: string
}

const hasError = (body: unknown): body is { error: GraphErrorBody } => typeof body === 'object' && body !== null && 'error' in body

const RATE_LIMITS = new Set([4, 17, 32, 613])
const BUDGET_TOO_LOW = new Set([1885272, 1885650, 1487901])
const NEEDS_PAYER = new Set([3858079, 3858081, 3858152])

function toMetaError(status: number, body: unknown, request: string): MetaError {
  const error = hasError(body) ? (body.error ?? {}) : {}
  const code = error.code ?? 0
  const codes = [code, error.error_subcode ?? 0]
  // Not Meta's message: for a bad token it can quote the token.
  log('warn', 'meta_refused', { request, status, code, subcode: error.error_subcode, trace: error.fbtrace_id })

  if (code === 190 || code === 102) {
    return new MetaError('auth', 'Meta no longer accepts the sign-in for this ad account. Connect Facebook again on the Accounts screen, then retry.')
  }
  if (RATE_LIMITS.has(code) || (code >= 80_000 && code < 80_100) || status === 429) {
    return new MetaError('rate_limited', 'Meta is limiting how many changes this ad account can make. Wait a few minutes and try again.')
  }
  if (!hasError(body) || status >= 500 || error.is_transient || code === 1 || code === 2) {
    return new MetaError('unavailable', 'Meta is having trouble right now. Try again in a few minutes.', true)
  }

  const reason = explain(error)
  if (code === 100 && error.error_subcode === 33) {
    return new MetaError('missing', 'Meta cannot find this, or this sign-in can no longer manage it. Check it in Meta Ads Manager.')
  }
  if (code === 3 || code === 10 || code === 294 || (code >= 200 && code < 300)) {
    return new MetaError('permission', `Meta says this sign-in is not allowed to do that. ${reason}`)
  }
  if (codes.some((c) => BUDGET_TOO_LOW.has(c))) return new MetaError('rejected', `Meta says the budget is too low. ${reason} Raise the daily budget and try again.`)
  if (codes.some((c) => NEEDS_PAYER.has(c))) {
    return new MetaError('rejected', `Meta refused this. ${reason} Set a default beneficiary and payer for this ad account in Meta Ads Manager, or leave out the countries that need them.`)
  }
  return new MetaError('rejected', `Meta refused this. ${reason}`)
}

/** Meta's own explanation, preferring the text it writes for people. */
function explain(error: GraphErrorBody): string {
  const parts = error.error_user_msg ? [error.error_user_title, error.error_user_msg] : [error.message?.replace(/^\(#\d+\)\s*/, '') ?? 'It gave no reason.']
  return parts
    .filter((part) => part !== undefined && part !== '')
    .map((part) => (/[.!?]$/.test(part!.trim()) ? part!.trim() : `${part!.trim()}.`))
    .join(' ')
    .slice(0, 600)
}
