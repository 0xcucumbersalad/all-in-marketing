import { createHmac } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { GraphError, graphClient, requestToken, requirePublicUrl } from '../src/worker/platforms/meta-graph'
import { env, failure, fakeGraph, graphError } from './meta-fake'

vi.spyOn(console, 'warn').mockImplementation(() => {})

const client = (graph: ReturnType<typeof fakeGraph>) => graphClient({ env, fetch: graph.fetch, platform: 'Facebook', token: 'tok' })
const refuse = (error: Record<string, unknown>, status?: number, headers?: Record<string, string>) => client(fakeGraph(() => graphError(error, status, headers)))

describe('requests', () => {
  it('sends the token in the header and the proof with every call', async () => {
    const graph = fakeGraph(() => ({ id: '1' }))
    await client(graph).get('me', { fields: 'id' })
    await client(graph).post('page/feed', { message: 'Hi & bye', nested: [{ media_fbid: '9' }], gone: undefined, published: false })

    const proof = createHmac('sha256', 'app-secret').update('tok').digest('hex')
    for (const call of graph.calls) {
      expect(call.url.origin).toBe('https://graph.facebook.com')
      expect(call.url.pathname).toMatch(/^\/v27\.0\//)
      expect(call.headers.get('authorization')).toBe('Bearer tok')
      expect(call.params.appsecret_proof).toBe(proof)
      expect(call.url.toString()).not.toContain('tok&')
      expect(call.params.access_token).toBeUndefined()
    }
    expect(graph.calls[1]!.params).toEqual({ message: 'Hi & bye', nested: '[{"media_fbid":"9"}]', published: 'false', appsecret_proof: proof })
    expect(graph.calls[1]!.url.search).toBe('')
  })

  it('keeps the app secret and code out of the token URL', async () => {
    const graph = fakeGraph(() => ({ access_token: 'new', expires_in: 60 }))
    await requestToken({ env, fetch: graph.fetch, platform: 'Facebook' }, { code: 'the-code' })
    expect(graph.calls[0]!.url.toString()).toBe('https://graph.facebook.com/v27.0/oauth/access_token')
    expect(graph.calls[0]!.params).toEqual({ client_id: 'app-1', client_secret: 'app-secret', code: 'the-code' })
  })

  it('follows paging to the end, past an empty page, without reusing the token in the next link', async () => {
    const next = (after: string) => ({ next: `https://graph.facebook.com/v27.0/me/accounts?access_token=tok&after=${after}` })
    const graph = fakeGraph(({ params }) => {
      if (!params.after) return { data: [1, 2], paging: next('a') }
      return params.after === 'a' ? { data: [], paging: next('b') } : { data: [3], paging: { cursors: { after: 'c' } } }
    })
    expect(await client(graph).list('me/accounts')).toEqual([1, 2, 3])
    expect(graph.calls.every((call) => !call.url.toString().includes('access_token'))).toBe(true)
  })
})

describe('errors', () => {
  it.each([
    [{ code: 190, error_subcode: 463 }, 'auth', false],
    [{ code: 4 }, 'rate_limited', true],
    [{ code: 17 }, 'rate_limited', true],
    [{ code: 32 }, 'rate_limited', true],
    [{ code: 613 }, 'rate_limited', true],
    [{ code: 80001 }, 'rate_limited', true],
    [{ code: 80002 }, 'rate_limited', true],
    [{ code: 10 }, 'auth', false],
    [{ code: 200 }, 'auth', false],
    [{ code: 283 }, 'auth', false],
    [{ code: 368 }, 'rejected', false],
    [{ code: 506 }, 'duplicate', false],
    [{ code: 100, message: '(#100) Invalid parameter' }, 'rejected', false],
    [{ code: 324 }, 'media', false],
    [{ code: 36003, error_subcode: 2207009 }, 'media', false],
    [{ code: 9004, error_subcode: 2207052 }, 'media', false],
    [{ code: -2, error_subcode: 2207003 }, 'media', true],
    [{ code: 9, error_subcode: 2207042 }, 'rate_limited', true],
    [{ code: 9007, error_subcode: 2207027 }, 'unavailable', true],
    [{ code: 2, is_transient: true }, 'unavailable', true],
  ])('maps %o to %s', async (body, code, retryable) => {
    const error = await failure(refuse(body).get('x'))
    expect(error).toMatchObject({ code, retryable, delivered: 'no' })
    expect(error).toBeInstanceOf(GraphError)
  })

  it('does not treat a spam block as a rate limit, though Meta gives it the same code', async () => {
    expect(await failure(refuse({ code: 4, error_subcode: 2207051 }).get('x'))).toMatchObject({ code: 'rejected', retryable: false })
  })

  it('prefers the text Meta wrote for people and drops the code prefix', async () => {
    expect((await failure(refuse({ code: 100, message: '(#100) x', error_user_msg: 'Pick another image' }).get('x'))).message).toBe('Facebook refused the request: Pick another image.')
    expect((await failure(refuse({ code: 100, message: '(#100) Bad field' }).get('x'))).message).toBe('Facebook refused the request: Bad field.')
  })

  it('never repeats the token', async () => {
    expect((await failure(refuse({ code: 190, message: 'Malformed access token tok' }).get('x'))).message).not.toContain('tok ')
    expect((await failure(refuse({ code: 100, message: 'Bad value tok' }).get('x'))).message).toBe('Facebook refused the request: Bad value [token].')
  })

  it('reads from the usage header when a limit lifts, also on a 429', async () => {
    const headers = { 'x-business-use-case-usage': JSON.stringify({ 1: [{ estimated_time_to_regain_access: 0 }], 2: [{ estimated_time_to_regain_access: 19 }] }) }
    for (const status of [400, 429]) {
      expect(await failure(refuse({ code: 80001 }, status, headers).get('x'))).toMatchObject({ code: 'rate_limited', retryAfterSeconds: 19 * 60 })
    }
  })

  it('treats an unclear answer to a publishing request as maybe delivered', async () => {
    const unclear = [
      new TypeError('network'),
      new Response('oops', { status: 502 }),
      new Response('not json'),
      graphError({ code: 1 }),
      graphError({ code: 2, is_transient: true }),
      graphError({ code: -1, error_subcode: 2207001 }),
    ]
    for (const answer of unclear) {
      expect(await failure(client(fakeGraph(() => answer)).post('x', {}, { publishes: true }))).toMatchObject({ delivered: 'maybe', retryable: false })
    }
  })

  it('treats a clear refusal of a publishing request as not delivered', async () => {
    for (const body of [{ code: 190 }, { code: 32 }, { code: 506 }, { code: 100 }, { code: 9007, error_subcode: 2207027 }]) {
      expect((await failure(refuse(body).post('x', {}, { publishes: true }))).delivered).toBe('no')
    }
  })
})

describe('requirePublicUrl', () => {
  it.each(['http://localhost:5180', 'https://localhost', 'https://127.0.0.1', 'http://runsheet.example', ''])('refuses %s', (PUBLIC_URL) => {
    expect(() => requirePublicUrl({ PUBLIC_URL }, 'Instagram')).toThrow(/Send this post from the deployed app/)
  })
  it('accepts a public https address', () => {
    expect(() => requirePublicUrl(env, 'Instagram')).not.toThrow()
  })
})
