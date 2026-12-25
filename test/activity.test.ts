import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ActivityPage, DemoFeedItem } from '../src/shared/contract'
import { dispatchDue } from '../src/worker/publish/dispatch'
import { NOW, setUp } from './activity-db'

vi.mock('../src/worker/publish/dispatch', () => ({ dispatchDue: vi.fn(async () => 1) }))
const dispatch = vi.mocked(dispatchDue)

let db: ReturnType<typeof setUp>
beforeEach(() => {
  db = setUp()
  dispatch.mockReset().mockResolvedValue(1)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  db.channel('shop')
  db.channel('workshop')
})

const ids = (page: ActivityPage) => page.items.map((item) => item.target.id)
const list = (query = '') => db.get<ActivityPage>(`/activity${query}`)

/** Follows cursors to the end. `between` runs after each page, as if something else changed the data. */
async function readAll(query: string, between: (page: number) => void = () => {}) {
  const seen: string[] = []
  let cursor: string | null = null
  let page = 0
  do {
    const result: ActivityPage = await list(`?${query}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)
    seen.push(...ids(result))
    cursor = result.nextCursor
    between(++page)
  } while (cursor)
  return seen
}

describe('GET /activity', () => {
  /** `count` published targets, three to a millisecond, newest last. */
  function publish(count: number) {
    const made = []
    for (let i = 0; i < count; i++) {
      const id = `t${String(i).padStart(2, '0')}`
      db.post(`p-${id}`)
      db.target(id, `p-${id}`, i % 2 ? 'workshop' : 'shop', 'published', { updated_at: NOW + Math.floor(i / 3) })
      made.push(id)
    }
    return made
  }

  it('lists every row once, newest first, when page breaks fall inside a shared timestamp', async () => {
    const made = publish(14)
    for (const limit of [1, 2, 4, 5, 14]) expect(await readAll(`limit=${limit}`)).toEqual(made.toReversed())
  })

  it('never repeats a row, or skips one that did not change, while rows change between pages', async () => {
    const made = publish(12)
    const seen = await readAll('limit=4', (page) => {
      if (page !== 1) return
      // One already listed and one still to come both change, and a new one arrives.
      db.sqlite.exec(`UPDATE post_targets SET updated_at = ${NOW + 100} WHERE id IN ('t10', 't03')`)
      db.post('p-new')
      db.target('new', 'p-new', 'shop', 'published', { updated_at: NOW + 101 })
    })
    expect(new Set(seen).size).toBe(seen.length)
    expect(seen).toEqual(made.toReversed().filter((id) => id !== 't03'))
    expect(ids(await list('?limit=3'))).toEqual(['new', 't10', 't03'])
  })

  it('ends without an empty last page, and refuses a cursor it did not make', async () => {
    publish(4)
    expect((await list('?limit=4')).nextCursor).toBeNull()
    await expect(list('?cursor=nonsense')).rejects.toThrow(/422/)
  })

  it('leaves drafts out and filters by view and account', async () => {
    for (const status of ['draft', 'scheduled', 'queued', 'publishing', 'waiting', 'published', 'failed', 'unknown']) {
      db.post(`p-${status}`)
      db.target(status, `p-${status}`, status === 'unknown' ? 'workshop' : 'shop', status, { next_run_at: Date.now() + 3_600_000 })
    }
    db.post('p-due')
    db.target('due', 'p-due', 'shop', 'scheduled', { next_run_at: Date.now() - 1_000 })

    const all = await list()
    expect(ids(all).toSorted()).toEqual(['due', 'failed', 'published', 'publishing', 'queued', 'scheduled', 'unknown', 'waiting'])
    expect(all.counts).toEqual({ attention: 2, inFlight: 4 })
    expect(ids(await list('?view=attention')).toSorted()).toEqual(['failed', 'unknown'])
    expect(ids(await list('?view=in_flight')).toSorted()).toEqual(['due', 'publishing', 'queued', 'waiting'])
    expect(ids(await list('?view=published'))).toEqual(['published'])

    const shop = await list('?view=attention&channelId=shop')
    expect(ids(shop)).toEqual(['failed'])
    expect(shop.counts).toEqual({ attention: 1, inFlight: 4 })
  })

  it('returns each target with its own text, media and events, and no credentials', async () => {
    db.post('p1', { body: `${'a'.repeat(499)}😀 and more` })
    db.target('t1', 'p1', 'shop', 'failed', { error_message: 'Refused.' })
    db.target('t2', 'p1', 'workshop', 'published', { body_override: 'Shorter', updated_at: NOW - 1 })
    for (const [position, kind] of ['video', 'image', 'image'].entries()) {
      db.insert('media', { id: `m${position}`, key: `m${position}.bin`, kind, mime: 'x/y', filename: 'f', bytes: 1, ready: 1, created_at: NOW })
      db.insert('post_media', { post_id: 'p1', media_id: `m${position}`, position })
    }
    db.insert('events', { post_id: 'p1', target_id: 't1', kind: 'failed', message: 'Refused.', at: NOW + 2 })
    db.insert('events', { post_id: 'p1', target_id: 't1', kind: 'sent', message: 'Sending.', at: NOW + 1 })
    db.insert('events', { post_id: 'p1', target_id: 't2', kind: 'published', message: 'Published.', at: NOW })

    const page = await list()
    const [first, second] = page.items
    expect(first!.post).toEqual({ id: 'p1', text: `${'a'.repeat(499)}…`, scheduledAt: NOW, thumbnailUrl: '/m/m1.bin', mediaCount: 3 })
    expect(first!.events.map((event) => event.message)).toEqual(['Sending.', 'Refused.'])
    expect(second!.post.text).toBe('Shorter')
    expect(second!.channel.id).toBe('workshop')
    expect(second!.events.map((event) => event.message)).toEqual(['Published.'])
    expect(JSON.stringify(page)).not.toContain('secret-ciphertext')
  })

  it('answers the poll for counts without walking the whole table', async () => {
    db.seen.length = 0
    expect(await list('?view=attention&limit=1')).toEqual({ items: [], nextCursor: null, counts: { attention: 0, inFlight: 0 } })
    expect(db.seen).toHaveLength(2)
    for (const query of db.seen) {
      const plan = db.sqlite.prepare(`EXPLAIN QUERY PLAN ${query}`).all().map((step) => String(step.detail)).join('\n')
      expect(plan).toContain('post_targets_status_idx')
      expect(plan).not.toContain('SCAN')
    }
  })
})

describe('POST /targets/:id/retry', () => {
  beforeEach(() => {
    db.post('p1')
    db.target('t1', 'p1', 'shop', 'failed', {
      attempts: 4,
      polls: 9,
      claimed_at: NOW,
      state: '{"step":"processing"}',
      error_code: 'rejected',
      error_message: 'Refused.',
    })
    db.target('other', 'p1', 'workshop', 'published')
  })

  it('puts a failed target back in line from the start and sends it now', async () => {
    const before = Date.now()
    const { status, body } = await db.send('/targets/t1/retry')
    expect(status).toBe(200)
    expect(body).toMatchObject({ id: 't1', status: 'scheduled', attempts: 0, errorCode: null, errorMessage: null, bodyOverride: null })

    const row = db.row('post_targets', 't1')
    expect(row).toMatchObject({ status: 'scheduled', attempts: 0, polls: 0, claimed_at: null, state: null, error_code: null, error_message: null })
    expect(row.next_run_at).toBeGreaterThanOrEqual(before)
    expect(db.eventsOf('t1')).toEqual([{ kind: 'retrying', message: 'You sent it again.' }])
    expect(db.row('posts', 'p1').status).toBe('publishing')
    expect(db.row('post_targets', 'other').status).toBe('published')
    expect(dispatch).toHaveBeenCalledExactlyOnceWith(expect.anything(), row.next_run_at, 'p1')
  })

  it('sends once when pressed twice', async () => {
    const results = await Promise.all([db.send('/targets/t1/retry'), db.send('/targets/t1/retry'), db.send('/targets/t1/retry', { bodyOverride: 'Late' })])
    expect(results.map((result) => result.status).toSorted()).toEqual([200, 409, 409])
    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(db.eventsOf('t1')).toHaveLength(1)
  })

  it.each(['draft', 'scheduled', 'queued', 'publishing', 'waiting', 'published', 'unknown'])('refuses a target that is %s and leaves it alone', async (status) => {
    db.sqlite.exec(`UPDATE post_targets SET status = '${status}' WHERE id = 't1'`)
    const before = db.row('post_targets', 't1')
    expect((await db.send('/targets/t1/retry', { bodyOverride: 'New' })).status).toBe(409)
    expect(db.row('post_targets', 't1')).toEqual(before)
    expect(db.eventsOf('t1')).toEqual([])
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('saves corrected text for this account only, and null goes back to the shared text', async () => {
    expect((await db.send('/targets/t1/retry', { bodyOverride: 'Better words' })).body).toMatchObject({ bodyOverride: 'Better words' })
    expect(db.eventsOf('t1')).toEqual([{ kind: 'retrying', message: 'You changed the text and sent it again.' }])
    expect(db.row('posts', 'p1').body).toBe('Text of p1')

    db.sqlite.exec("UPDATE post_targets SET status = 'failed' WHERE id = 't1'")
    expect((await db.send('/targets/t1/retry')).body).toMatchObject({ bodyOverride: 'Better words' })
    db.sqlite.exec("UPDATE post_targets SET status = 'failed' WHERE id = 't1'")
    expect((await db.send('/targets/t1/retry', { bodyOverride: null })).body).toMatchObject({ bodyOverride: null })
  })

  it('checks the corrected text, not the old one, and saves nothing when it does not fit', async () => {
    const before = db.row('post_targets', 't1')
    const refused = await db.send('/targets/t1/retry', { bodyOverride: 'x'.repeat(281) })
    expect(refused).toMatchObject({ status: 422, body: { error: { code: 'not_publishable' } } })
    expect(db.row('post_targets', 't1')).toEqual(before)

    db.sqlite.exec(`UPDATE post_targets SET body_override = '${'x'.repeat(281)}' WHERE id = 't1'`)
    expect((await db.send('/targets/t1/retry')).status).toBe(422)
    expect((await db.send('/targets/t1/retry', { bodyOverride: 'Short' })).status).toBe(200)
  })

  it('refuses while the account needs reconnecting, but another broken account does not matter', async () => {
    db.sqlite.exec("UPDATE channels SET status = 'needs_reconnect' WHERE id = 'shop'")
    expect((await db.send('/targets/t1/retry')).body.error?.code).toBe('needs_reconnect')
    expect(db.row('post_targets', 't1').status).toBe('failed')

    db.sqlite.exec("UPDATE channels SET status = CASE id WHEN 'shop' THEN 'active' ELSE 'disconnected' END")
    expect((await db.send('/targets/t1/retry')).status).toBe(200)
  })

  it('stays due when the queue cannot be reached, so the schedule picks it up', async () => {
    dispatch.mockRejectedValue(new Error('queue down'))
    expect(await db.send('/targets/t1/retry')).toMatchObject({ status: 200, body: { status: 'scheduled' } })
    expect((await list('?view=in_flight')).items).toHaveLength(1)
  })

  it('says so when the target is gone', async () => {
    expect((await db.send('/targets/nope/retry')).status).toBe(404)
  })
})

describe('POST /targets/:id/resolve', () => {
  beforeEach(() => {
    db.post('p1')
    db.target('t1', 'p1', 'shop', 'unknown', { attempts: 1, error_code: 'connection_lost', error_message: 'It may be live.', next_run_at: NOW })
  })

  it('records a post that was found, with its link, at the time it went out', async () => {
    const url = 'https://x.com/shop/status/1'
    const { status, body } = await db.send('/targets/t1/resolve', { outcome: 'published', url })
    expect(status).toBe(200)
    expect(body).toMatchObject({ status: 'published', externalUrl: url, publishedAt: NOW, errorCode: null, errorMessage: null, nextRunAt: null })
    expect(db.eventsOf('t1')).toEqual([{ kind: 'resolved', message: 'You found it on the account.' }])
    expect(db.row('posts', 'p1').status).toBe('published')
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('works without a link, and takes only https links', async () => {
    for (const url of ['javascript:alert(1)', 'http://x.com/shop/status/1']) {
      expect((await db.send('/targets/t1/resolve', { outcome: 'published', url })).status).toBe(422)
    }
    expect((await db.send('/targets/t1/resolve', { outcome: 'published' })).body).toMatchObject({ status: 'published', externalUrl: null })
  })

  it('makes a post that was not there safe to retry, without sending it', async () => {
    expect((await db.send('/targets/t1/resolve', { outcome: 'not_published' })).body).toMatchObject({ status: 'failed', errorCode: 'not_published', publishedAt: null })
    expect(db.row('posts', 'p1').status).toBe('attention')
    expect(dispatch).not.toHaveBeenCalled()

    expect((await db.send('/targets/t1/retry')).status).toBe(200)
    expect(dispatch).toHaveBeenCalledTimes(1)
  })

  it('keeps the first answer when two arrive together', async () => {
    const results = await Promise.all([db.send('/targets/t1/resolve', { outcome: 'published' }), db.send('/targets/t1/resolve', { outcome: 'not_published' })])
    expect(results.map((result) => result.status).toSorted()).toEqual([200, 409])
    expect(db.eventsOf('t1')).toHaveLength(1)
    const winner = results.find((result) => result.status === 200)!
    expect(db.row('post_targets', 't1').status).toBe(winner.body.status)
  })

  it.each(['draft', 'scheduled', 'queued', 'publishing', 'waiting', 'published', 'failed'])('refuses a target that is %s', async (status) => {
    db.sqlite.exec(`UPDATE post_targets SET status = '${status}' WHERE id = 't1'`)
    for (const outcome of ['published', 'not_published']) expect((await db.send('/targets/t1/resolve', { outcome })).status).toBe(409)
    expect(db.row('post_targets', 't1').status).toBe(status)
    expect(db.eventsOf('t1')).toEqual([])
  })
})

describe('GET /demo-feed', () => {
  it('lists newest first, with media paths, for all accounts or one', async () => {
    db.insert('demo_feed', { id: 'a', channel_id: 'shop', body: 'First', media_keys: '["one.jpg","two.mp4"]', at: NOW })
    db.insert('demo_feed', { id: 'b', channel_id: 'workshop', body: 'Second', at: NOW + 1 })
    const feed = await db.get<DemoFeedItem[]>('/demo-feed')
    expect(feed.map((item) => [item.id, item.channel.id, item.mediaUrls])).toEqual([
      ['b', 'workshop', []],
      ['a', 'shop', ['/m/one.jpg', '/m/two.mp4']],
    ])
    expect((await db.get<DemoFeedItem[]>('/demo-feed?channelId=shop')).map((item) => item.id)).toEqual(['a'])
  })
})
