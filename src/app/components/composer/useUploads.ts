import { useEffect, useRef, useState } from 'react'
import type { Media } from '@shared/contract'
import { toast } from 'sonner'
import { messageOf } from '@/lib/api'
import { uploadFile } from '@/lib/upload'

export interface PendingUpload {
  key: string
  file: File
  /** 0 to 1. */
  progress: number
  error: string | null
}

/** Uploads files one after another, so they join the post in the order they were dropped. */
export function useUploads(onDone: (media: Media) => void) {
  const [items, setItems] = useState<PendingUpload[]>([])
  const controllers = useRef(new Map<string, AbortController>())
  const line = useRef<Promise<void>>(Promise.resolve())
  const done = useRef(onDone)
  useEffect(() => {
    done.current = onDone
  })
  useEffect(() => {
    const running = controllers.current
    return () => running.forEach((controller) => controller.abort())
  }, [])

  const change = (key: string, next: Partial<PendingUpload>) =>
    setItems((list) => list.map((item) => (item.key === key ? { ...item, ...next } : item)))
  const drop = (key: string) => {
    controllers.current.delete(key)
    setItems((list) => list.filter((item) => item.key !== key))
  }

  function start(key: string, file: File) {
    const controller = new AbortController()
    controllers.current.set(key, controller)
    line.current = line.current.then(async () => {
      if (controller.signal.aborted) return
      try {
        const media = await uploadFile(file, {
          signal: controller.signal,
          onProgress: (progress) => change(key, { progress }),
          onNotice: (message) => toast.info(message),
        })
        if (controller.signal.aborted) return
        drop(key)
        done.current(media)
      } catch (error) {
        if (!controller.signal.aborted) change(key, { error: messageOf(error) })
      }
    })
  }

  return {
    items,
    add(files: File[]) {
      const added = files.map((file) => ({ key: crypto.randomUUID(), file, progress: 0, error: null }))
      setItems((list) => list.concat(added))
      for (const { key, file } of added) start(key, file)
    },
    retry(item: PendingUpload) {
      change(item.key, { error: null, progress: 0 })
      start(item.key, item.file)
    },
    remove(key: string) {
      controllers.current.get(key)?.abort()
      drop(key)
    },
  }
}

export type Uploads = ReturnType<typeof useUploads>
