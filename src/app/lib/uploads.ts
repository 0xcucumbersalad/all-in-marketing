import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import type { Media } from '@shared/contract'
import { keys, messageOf } from './api'
import { isTemporary, uploadFile } from './upload'

// Uploads belong to the app, not to a screen, so a long video keeps going when
// the person moves on. Whichever screen is open shows them.

export interface UploadItem {
  key: string
  name: string
  state: 'waiting' | 'working' | 'failed' | 'done'
  /** 0 to 1, or null while the file is still being prepared. */
  progress: number | null
  /** Why it failed, or something to know about the result. */
  message: string | null
  canRetry: boolean
}

/** Called with the media when a file is ready, or null when it failed or was canceled. A retry reports again. */
type OnSettled = (key: string, media: Media | null) => void

interface Job {
  file: File
  stop: AbortController
  onSettled: OnSettled
}

/** Decoding a large photo takes a lot of memory, so not all at once. */
const AT_ONCE = 2

let items: UploadItem[] = []
const jobs = new Map<string, Job>()
const listeners = new Set<() => void>()
let counter = 0

function setItems(next: UploadItem[]) {
  items = next
  for (const listener of listeners) listener()
}
const change = (key: string, patch: Partial<UploadItem>) => setItems(items.map((item) => (item.key === key ? { ...item, ...patch } : item)))
const remove = (key: string) => {
  jobs.delete(key)
  setItems(items.filter((item) => item.key !== key))
}

const isActive = (item: UploadItem) => item.state === 'waiting' || item.state === 'working'
const warnBeforeLeaving = (event: BeforeUnloadEvent) => event.preventDefault()

function startNext() {
  if (items.some(isActive)) window.addEventListener('beforeunload', warnBeforeLeaving)
  else window.removeEventListener('beforeunload', warnBeforeLeaving)

  const free = AT_ONCE - items.filter((item) => item.state === 'working').length
  for (const item of items.filter((item) => item.state === 'waiting').slice(0, Math.max(0, free))) void run(item.key)
}

async function run(key: string) {
  const job = jobs.get(key)
  if (!job) return
  change(key, { state: 'working' })
  let notice: string | null = null
  try {
    const media = await uploadFile(job.file, {
      signal: job.stop.signal,
      onProgress: (progress) => change(key, { progress }),
      onNotice: (message) => {
        notice = message
      },
    })
    job.onSettled(key, media)
    // Without a notice there is nothing more to say: the file itself shows up.
    if (notice) change(key, { state: 'done', message: notice })
    else remove(key)
    if (listeners.size === 0) toast.success(`${media.filename} is in the library`)
  } catch (error) {
    if (!job.stop.signal.aborted) {
      change(key, { state: 'failed', message: messageOf(error), canRetry: isTemporary(error) })
      if (listeners.size === 0) toast.error(messageOf(error))
    }
    job.onSettled(key, null)
  }
  startNext()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useUploads() {
  const queryClient = useQueryClient()
  const uploads = useSyncExternalStore(subscribe, () => items)

  /** Starts uploading and returns a key per file, in order. */
  const add = useCallback(
    (files: File[], onSettled?: OnSettled): string[] => {
      const added = files.map((file): UploadItem => ({ key: `upload-${++counter}`, name: file.name, state: 'waiting', progress: null, message: null, canRetry: false }))
      added.forEach(({ key }, index) =>
        jobs.set(key, {
          file: files[index]!,
          stop: new AbortController(),
          onSettled: (_, media) => {
            if (media) {
              queryClient.setQueryData<Media[]>(keys.media(), (old) => old && [media, ...old])
              void queryClient.invalidateQueries({ queryKey: keys.media() })
            }
            onSettled?.(key, media)
          },
        }),
      )
      setItems([...items, ...added])
      startNext()
      return added.map((item) => item.key)
    },
    [queryClient],
  )

  return { uploads, active: uploads.filter(isActive).length, add, cancel, retry, dismiss: remove }
}

function cancel(key: string) {
  const job = jobs.get(key)
  const waiting = items.some((item) => item.key === key && item.state === 'waiting')
  job?.stop.abort()
  remove(key)
  // A running one reports for itself when it stops.
  if (waiting) job?.onSettled(key, null)
  startNext()
}

function retry(key: string) {
  const job = jobs.get(key)
  if (!job) return
  job.stop = new AbortController()
  change(key, { state: 'waiting', progress: null, message: null })
  startNext()
}
