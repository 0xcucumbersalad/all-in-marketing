import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Media, Post, SavePostInput } from '@shared/contract'
import { emptyDraft, type Draft } from '@/components/composer/draft'
import type { Backup } from '@/components/composer/local'
import { conflictOf, createSession, type SessionStart } from '@/components/composer/session'
import { RequestError } from '@/lib/api'

const DELAY = 100
const offline = () => new RequestError(0, 'offline', 'Could not reach the server.')
const stale = () => new RequestError(409, 'stale', 'This post changed somewhere else.')

const picture = (id: string, alt = ''): Media => ({
  id,
  kind: 'image',
  mime: 'image/jpeg',
  filename: `${id}.jpg`,
  bytes: 1_000,
  width: 1_080,
  height: 1_080,
  durationMs: null,
  alt,
  url: `/m/${id}.jpg`,
  ready: true,
  createdAt: 1,
  usedIn: 0,
})

/** A server that keeps one post, checks `baseUpdatedAt`, and can be told to misbehave. */
function fakeServer(initial?: Post) {
  let post: Post | null = initial ?? null
  let clock = 100
  const calls: string[] = []
  let running = 0
  let overlapped = false
  /** Runs once, in place of the next request's answer. */
  let next: { before?: () => void; after?: () => void } = {}

  async function answer<T>(name: string, work: () => T): Promise<T> {
    calls.push(name)
    overlapped ||= running > 0
    running++
    const { before, after } = next
    next = {}
    await new Promise((resolve) => setTimeout(resolve, 50))
    running--
    before?.()
    const result = work()
    after?.()
    return result
  }
  const store = (input: SavePostInput, base: Partial<Post>) => {
    post = {
      id: 'p1',
      status: 'draft',
      scheduledAt: null,
      createdAt: 1,
      ...base,
      body: input.body,
      media: input.mediaIds.map((id) => picture(id)),
      targets: input.targets.map((target) => ({ ...target, id: target.channelId, status: 'draft', attempts: 0, nextRunAt: null, externalUrl: null, errorCode: null, errorMessage: null, publishedAt: null })),
      updatedAt: ++clock,
    }
    return post
  }

  return {
    calls,
    get post() {
      return post
    },
    get overlapped() {
      return overlapped
    },
    /** The next request never arrives. */
    dropRequest: () => (next = { before: () => { throw offline() } }),
    /** The next request is carried out, but its answer is lost. */
    dropAnswer: () => (next = { after: () => { throw offline() } }),
    changeElsewhere(body: string) {
      post = { ...post!, body, updatedAt: ++clock }
    },
    api: {
      post: () => answer('get', () => post!),
      createPost: (input: SavePostInput) => answer(`create ${input.body}`, () => store(input, {})),
      updatePost: (_id: string, input: SavePostInput) =>
        answer(`update ${input.body}`, () => {
          if (input.baseUpdatedAt !== undefined && input.baseUpdatedAt !== post!.updatedAt) throw stale()
          return store(input, post!)
        }),
      updateMedia: (id: string, { alt }: { alt: string }) => answer(`alt ${id} ${alt}`, () => picture(id, alt)),
      deletePost: () => answer('delete', () => undefined),
    },
  }
}

function setUp(server = fakeServer(), start: Partial<SessionStart> = {}) {
  const kept = new Map<string, Backup>()
  let keys = 0
  const onSaved = vi.fn()
  const session = createSession(
    { draft: emptyDraft(), post: null, key: 'new-0', ...start },
    {
      api: server.api,
      backups: { newKey: () => `new-${++keys}`, write: (key, backup) => kept.set(key, backup), remove: (key) => kept.delete(key) },
      onSaved,
      delayMs: DELAY,
      retryMs: [1_000, 5_000],
    },
  )
  const type = (body: string) => session.edit((draft: Draft) => ({ ...draft, body }))
  return { session, server, kept, onSaved, type }
}

const scheduledPost = (): Post => ({ id: 'p1', body: 'Old', status: 'scheduled', scheduledAt: 9_999, media: [], targets: [], createdAt: 1, updatedAt: 50 })

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe('autosaving a draft', () => {
  it('creates the post once, then updates it', async () => {
    const { session, server, type, onSaved } = setUp()
    type('H')
    type('He')
    await vi.advanceTimersByTimeAsync(DELAY + 60)
    type('Hello')
    await vi.advanceTimersByTimeAsync(DELAY + 60)
    expect(server.calls).toEqual(['create He', 'update Hello'])
    expect(onSaved.mock.calls.map(([, created]) => created)).toEqual([true, false])
    expect(session.getState().phase).toBe('saved')
  })

  it('does not create a post for picked accounts alone', async () => {
    const { session, server } = setUp()
    session.edit((draft) => ({ ...draft, targets: [{ channelId: 'c1', bodyOverride: null, options: {} }] }))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(server.calls).toEqual([])
    expect(session.isDirty()).toBe(false)
  })

  it('never overlaps requests, and sends what was typed meanwhile afterwards', async () => {
    const { session, server, type } = setUp()
    type('One')
    void session.save()
    await vi.advanceTimersByTimeAsync(10)
    type('Two')
    void session.save()
    type('Three')
    void session.save()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(server.overlapped).toBe(false)
    expect(server.calls).toEqual(['create One', 'update Three'])
    expect(server.post?.body).toBe('Three')
    expect(session.isDirty()).toBe(false)
  })

  it('keeps text in the browser while the server is away, and tries again', async () => {
    const { session, server, kept, type } = setUp()
    server.dropRequest()
    type('Precious')
    await vi.advanceTimersByTimeAsync(DELAY + 60)
    expect(session.getState().phase).toBe('failed')
    expect(kept.get('new-0')?.draft.body).toBe('Precious')
    await vi.advanceTimersByTimeAsync(1_100)
    expect(session.getState().phase).toBe('saved')
    expect(server.post?.body).toBe('Precious')
    expect(kept.size).toBe(0)
  })

  it('recognises its own save when the answer was lost', async () => {
    const { session, server, type } = setUp()
    type('First')
    await vi.advanceTimersByTimeAsync(DELAY + 60)
    server.dropAnswer()
    type('Second')
    await vi.advanceTimersByTimeAsync(DELAY + 60)
    expect(session.getState().phase).toBe('failed')
    type('Third')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(session.getState().phase).toBe('saved')
    expect(server.post?.body).toBe('Third')
  })
})

describe('a post changed somewhere else', () => {
  async function inConflict() {
    const setup = setUp()
    setup.type('Mine')
    await vi.advanceTimersByTimeAsync(DELAY + 60)
    setup.server.changeElsewhere('Theirs')
    setup.type('Mine, longer')
    await vi.advanceTimersByTimeAsync(DELAY + 60)
    return setup
  }

  it('stops saving until the person decides, and keeps the text', async () => {
    const { session, server, kept, type } = await inConflict()
    expect(conflictOf(session.getState().error)).toBe('stale')
    const before = server.calls.length
    type('Mine, longer still')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(server.calls.length).toBe(before)
    expect(server.post?.body).toBe('Theirs')
    expect(conflictOf(session.getState().error)).toBe('stale')
    expect(kept.get('p1')?.draft.body).toBe('Mine, longer still')
  })

  it('overwrites when asked, then goes on saving', async () => {
    const { session, server, type } = await inConflict()
    void session.overwrite()
    await vi.advanceTimersByTimeAsync(60)
    expect(server.post?.body).toBe('Mine, longer')
    type('Mine again')
    await vi.advanceTimersByTimeAsync(DELAY + 60)
    expect(server.post?.body).toBe('Mine again')
  })

  it('takes the other version when asked', async () => {
    const { session, server, kept } = await inConflict()
    session.replaceWith(server.post!)
    expect(session.getState()).toMatchObject({ draft: { body: 'Theirs' }, phase: 'saved', error: null })
    expect(kept.size).toBe(0)
  })
})

describe('a scheduled post', () => {
  const start = () => ({ draft: { ...emptyDraft(), body: 'Old' }, post: scheduledPost(), key: 'p1' })

  it('changes only when saved', async () => {
    const { session, server, kept, type } = setUp(fakeServer(scheduledPost()), start())
    type('New')
    await vi.advanceTimersByTimeAsync(60_000)
    await session.saveIfAuto()
    expect(server.calls).toEqual([])
    expect(session.isDirty()).toBe(true)
    expect(kept.get('p1')?.draft.body).toBe('New')
    void session.save()
    await vi.advanceTimersByTimeAsync(60)
    expect(server.post).toMatchObject({ body: 'New', status: 'scheduled', scheduledAt: 9_999 })
    expect(session.isDirty()).toBe(false)
  })

  it('can become a new draft when the original already went out', async () => {
    const { session, server, type } = setUp(fakeServer(scheduledPost()), start())
    server.api.updatePost = async () => {
      throw new RequestError(409, 'already_sent', 'This post has already started publishing.')
    }
    type('Too late')
    await expect(session.save()).rejects.toThrow('already started')
    expect(conflictOf(session.getState().error)).toBe('gone')
    void session.saveAsNew()
    await vi.advanceTimersByTimeAsync(60)
    expect(server.calls).toEqual(['create Too late'])
  })
})

describe('finishing', () => {
  it('saves the newest text before scheduling, and does not schedule when that fails', async () => {
    const { session, server, type } = setUp()
    type('Ready')
    const task = vi.fn(async (): Promise<Post> => ({ ...server.post!, status: 'scheduled', scheduledAt: 5_000 }))
    server.dropRequest()
    const failed = expect(session.run(task)).rejects.toThrow('Could not reach')
    await vi.advanceTimersByTimeAsync(60)
    await failed
    expect(task).not.toHaveBeenCalled()

    const done = session.run(task)
    await vi.advanceTimersByTimeAsync(60)
    await done
    expect(server.post?.body).toBe('Ready')
    expect(session.getState().server).toEqual({ id: 'p1', status: 'scheduled', scheduledAt: 5_000 })
  })

  it('trusts the post over a lost answer', async () => {
    const { session, server, type } = setUp()
    type('Ready')
    await vi.advanceTimersByTimeAsync(DELAY + 60)
    const saved = server.post!
    const lose = (post: Post) => {
      server.api.post = async () => post
      return session.run(async () => {
        throw offline()
      })
    }
    await expect(lose(saved)).rejects.toThrow('Could not reach')
    await expect(lose({ ...saved, status: 'publishing' })).resolves.toMatchObject({ status: 'publishing' })
    expect(session.getState().server?.status).toBe('publishing')
  })

  it('saves changed alt text with the picture, once', async () => {
    const { session, server } = setUp()
    session.edit((draft) => ({ ...draft, media: [picture('m1')] }))
    session.edit((draft) => ({ ...draft, media: draft.media.map((item) => ({ ...item, alt: 'A bike' })) }))
    await vi.advanceTimersByTimeAsync(DELAY + 200)
    session.edit((draft) => ({ ...draft, body: 'Text' }))
    await vi.advanceTimersByTimeAsync(DELAY + 200)
    expect(server.calls).toEqual(['create ', 'alt m1 A bike', 'update Text'])
  })
})
