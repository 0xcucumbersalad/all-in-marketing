export type SavePhase = 'saved' | 'waiting' | 'saving' | 'failed'

export interface AutosaveOptions {
  /** Sends the newest version. Never called again before it settles. */
  send: () => Promise<void>
  /** Whether changes save on their own. When false they wait for `flush`. */
  isAuto: () => boolean
  onPhase: (phase: SavePhase, error?: unknown) => void
  /** Whether the same request may work later, as when the connection dropped. */
  canRetry: (error: unknown) => boolean
  delayMs?: number
  retryMs?: number[]
}

/**
 * Decides when to save. Everything that touches the server for one post goes
 * through one line, so requests cannot overlap or land out of order. Typing
 * while a save is on its way leaves the post unsaved, and the next save sends
 * whatever is newest by then.
 */
export function createAutosave({ send, isAuto, onPhase, canRetry, delayMs = 900, retryMs = [3_000, 10_000, 30_000] }: AutosaveOptions) {
  let version = 0
  let savedVersion = 0
  let failures = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let line: Promise<unknown> = Promise.resolve()

  const isDirty = () => version !== savedVersion

  function wait(ms: number) {
    clearTimeout(timer)
    if (isAuto()) timer = setTimeout(() => flush().catch(() => {}), ms)
  }

  function enqueue<T>(job: () => Promise<T>): Promise<T> {
    const result = line.then(job)
    line = result.catch(() => {})
    return result
  }

  async function saveNewest() {
    clearTimeout(timer)
    if (!isDirty()) return
    const sending = version
    onPhase('saving')
    try {
      await send()
    } catch (error) {
      onPhase('failed', error)
      if (canRetry(error)) wait(retryMs[Math.min(failures++, retryMs.length - 1)] ?? delayMs)
      throw error
    }
    failures = 0
    // `reset` may have run while this was on its way.
    savedVersion = Math.max(savedVersion, sending)
    onPhase(isDirty() ? 'waiting' : 'saved')
    if (isDirty()) wait(delayMs)
  }

  /** Saves now, after anything already on its way. Rejects when the save fails. */
  const flush = () => enqueue(saveNewest)

  return {
    isDirty,
    flush,
    /** Something changed. */
    touch() {
      version++
      onPhase('waiting')
      wait(delayMs)
    },
    /** Runs `task` with the line to itself, without saving first. */
    alone: enqueue,
    /** Saves, then runs `task` with the line to itself. `task` does not run if saving fails. */
    exclusive: <T>(task: () => Promise<T>): Promise<T> =>
      enqueue(async () => {
        await saveNewest()
        return task()
      }),
    /** What is on screen now is what the server has. */
    reset() {
      clearTimeout(timer)
      savedVersion = version
      failures = 0
      onPhase('saved')
    },
  }
}
