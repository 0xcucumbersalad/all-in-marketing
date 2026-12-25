import type { Post } from '@shared/contract'
import { type api, messageOf, RequestError } from '@/lib/api'
import { createAutosave, type SavePhase } from './autosave'
import { type Draft, fingerprint, fromPost, hasContent, toSaveInput } from './draft'
import type { Backup } from './local'

type ServerFacts = Pick<Post, 'id' | 'status' | 'scheduledAt'>

export interface SessionState {
  draft: Draft
  /** What the server holds. Null until the first save. */
  server: ServerFacts | null
  phase: SavePhase
  error: unknown
  /** When text brought back from this browser was written, while a scheduled post waits for a decision about it. */
  restoredAt: number | null
}

export interface SessionStart {
  draft: Draft
  /** Null for a post that is not on the server yet. */
  post: Post | null
  /** Where unsaved text is kept in this browser. */
  key: string
  /** Text brought back from this browser, and the server version it was based on. */
  restored?: { base: number | null; at: number }
}

export interface SessionDeps {
  api: Pick<typeof api, 'post' | 'createPost' | 'updatePost' | 'updateMedia' | 'deletePost'>
  backups: { newKey(): string; write(key: string, backup: Backup): void; remove(key: string): void }
  onSaved: (post: Post, created: boolean) => void
  delayMs?: number
  retryMs?: number[]
}

const codeOf = (error: unknown) => (error instanceof RequestError ? error.code : null)
/** The request may or may not have been carried out. */
const isUnanswered = (error: unknown) => error instanceof RequestError && (error.status === 0 || error.status >= 500)

/**
 * stale  another tab or device changed the post
 * gone   it started publishing, or was deleted, so it cannot be saved to
 */
export function conflictOf(error: unknown): 'stale' | 'gone' | null {
  const code = codeOf(error)
  if (code === 'stale') return 'stale'
  return code === 'already_sent' || code === 'not_found' ? 'gone' : null
}

/**
 * One post being written. Lives outside React so that a save on its way
 * finishes after the page is left. Drafts save themselves; a post that is
 * already scheduled only changes on `save`.
 */
export function createSession(start: SessionStart, { api, backups, onSaved, delayMs, retryMs }: SessionDeps) {
  let state: SessionState = {
    draft: start.draft,
    server: start.post && facts(start.post),
    phase: 'saved',
    error: null,
    restoredAt: start.post?.status === 'scheduled' ? (start.restored?.at ?? null) : null,
  }
  let key = start.key
  let base = start.restored ? (start.restored.base ?? undefined) : start.post?.updatedAt
  /** Versions sent without an answer, any of which the server may hold. */
  const unanswered = new Set<string>()
  const savedAlt = new Map((start.post?.media ?? (start.restored ? [] : start.draft.media)).map((item) => [item.id, item.alt]))
  let resumed = false
  const listeners = new Set<() => void>()

  function set(change: Partial<SessionState>) {
    state = { ...state, ...change }
    for (const listener of listeners) listener()
  }

  const isAuto = () => state.server?.status !== 'scheduled' && !conflictOf(state.error)

  const autosave = createAutosave({
    send,
    delayMs,
    retryMs,
    isAuto,
    canRetry: (error) => isUnanswered(error) || (error instanceof RequestError && error.status === 429),
    onPhase(phase, error = null) {
      // A conflict stays on screen until the person decides, however much they type.
      set({ phase, error: phase === 'waiting' && conflictOf(state.error) ? state.error : error })
      if (phase !== 'saved') return
      backups.remove(key)
      if (state.restoredAt) set({ restoredAt: null })
    },
  })

  async function send() {
    const { draft, server } = state
    if (!server && !hasContent(draft)) return
    const input = toSaveInput(draft)
    accept(server ? await update(server.id, input) : await api.createPost(input))
    await saveAltText(draft)
  }

  async function update(id: string, input: ReturnType<typeof toSaveInput>): Promise<Post> {
    const attempt = () => api.updatePost(id, { ...input, baseUpdatedAt: base })
    try {
      return await attempt()
    } catch (error) {
      if (isUnanswered(error)) unanswered.add(fingerprint(input))
      if (codeOf(error) !== 'stale' || unanswered.size === 0) throw error
      // The change "somewhere else" may be our own save whose answer was lost.
      const theirs = await api.post(id)
      if (!unanswered.has(fingerprint(toSaveInput(fromPost(theirs))))) throw error
      base = theirs.updatedAt
      return attempt()
    }
  }

  function accept(post: Post) {
    const created = !state.server
    base = post.updatedAt
    unanswered.clear()
    if (created) {
      backups.remove(key)
      key = post.id
      keepLocally()
    }
    set({ server: facts(post) })
    onSaved(post, created)
  }

  /** Without an answer the post itself tells whether it was scheduled or sent after all. */
  async function carriedOut(before: ServerFacts): Promise<Post | null> {
    const post = await api.post(before.id).catch(() => null)
    return post && (post.status !== before.status || post.scheduledAt !== before.scheduledAt) ? post : null
  }

  /** Alt text belongs to the picture, not to the post, so it is saved on its own. */
  async function saveAltText(draft: Draft) {
    for (const { id, alt } of draft.media) {
      if (savedAlt.get(id) === alt) continue
      try {
        await api.updateMedia(id, { alt })
        savedAlt.set(id, alt)
      } catch (error) {
        const status = error instanceof RequestError ? error.status : 0
        throw new RequestError(status, 'alt_text', `The post is saved, but its alt text is not. ${messageOf(error)}`)
      }
    }
  }

  const keepLocally = () => backups.write(key, { draft: state.draft, base: base ?? null, at: Date.now() })

  function edit(change: (draft: Draft) => Draft) {
    const draft = change(state.draft)
    if (draft === state.draft) return
    for (const { id, alt } of draft.media) if (!savedAlt.has(id)) savedAlt.set(id, alt)
    set({ draft })
    if (state.server || hasContent(draft)) {
      keepLocally()
      autosave.touch()
    } else {
      autosave.reset()
    }
  }

  return {
    /** Queues text brought back from this browser to be saved. Call it once the post is on screen. */
    resume() {
      if (start.restored && !resumed) autosave.touch()
      resumed = true
    },
    keepRestored: () => set({ restoredAt: null }),
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    edit,
    isDirty: autosave.isDirty,
    /** Saves now. Rejects with the reason when it cannot. */
    save: autosave.flush,
    /** Saves now if this post saves itself. Edits to a scheduled post stay as they are. */
    saveIfAuto: async () => {
      if (isAuto()) await autosave.flush()
    },
    /** Deletes the post and forgets what is on screen. */
    async remove() {
      const { server } = state
      autosave.reset()
      if (server) await autosave.alone(() => api.deletePost(server.id))
      backups.remove(key)
    },
    /** Saves, then schedules, publishes or whatever else changes the post on the server. */
    run: (task: (id: string) => Promise<Post>): Promise<Post> =>
      autosave.exclusive(async () => {
        if (!state.server) throw new RequestError(0, 'empty', 'Write something or add media first.')
        try {
          const post = await task(state.server.id)
          accept(post)
          return post
        } catch (error) {
          if (conflictOf(error)) set({ phase: 'failed', error })
          const post = isUnanswered(error) ? await carriedOut(state.server) : null
          if (!post) throw error
          accept(post)
          return post
        }
      }),
    /** Saves over a version made elsewhere. */
    overwrite() {
      base = undefined
      set({ error: null })
      return autosave.flush()
    },
    /** Drops what is on screen for what the server has. */
    replaceWith(post: Post) {
      base = post.updatedAt
      for (const item of post.media) savedAlt.set(item.id, item.alt)
      set({ draft: fromPost(post), server: facts(post), error: null })
      autosave.reset()
    },
    /** Keeps what is on screen as a new draft, leaving the original alone. */
    saveAsNew() {
      backups.remove(key)
      key = backups.newKey()
      base = undefined
      set({ server: null, error: null })
      autosave.touch()
      return autosave.flush()
    },
  }
}

export type Session = ReturnType<typeof createSession>

const facts = ({ id, status, scheduledAt }: Post): ServerFacts => ({ id, status, scheduledAt })
