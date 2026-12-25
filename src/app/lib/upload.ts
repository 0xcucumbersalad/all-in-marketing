import { MAX_UPLOAD_BYTES, type Media, type StartUploadInput, UPLOAD_PART_BYTES } from '@shared/contract'
import { api, RequestError } from './api'
import { formatBytes } from './format'
import { toJpeg } from './image'
import { SNIFF_BYTES, type SniffedType, sniffType } from '@shared/media-type'
import { readVideo } from './video'

export interface UploadOptions {
  /** 0 to 1. First called, with 0, once the file is prepared and starts to upload. */
  onProgress?: (fraction: number) => void
  /** Something about the result the person should know, such as a GIF that became a still. */
  onNotice?: (message: string) => void
  signal?: AbortSignal
}

/** What the file input offers. */
export const ACCEPTED_FILES = 'image/*,video/mp4,video/quicktime'

const PARALLEL_PARTS = 3
/** Waits between tries, in ms. About 15 seconds in all, enough for a phone to change networks. */
const RETRY_WAITS = [500, 1_000, 2_000, 4_000, 8_000]

/**
 * Prepares a file (images become JPEG), uploads it in parts, and resolves once
 * it is ready to use. Rejects with an error whose message can be shown, or an
 * AbortError after `signal` fires.
 */
export async function uploadFile(file: File, { onProgress, onNotice, signal }: UploadOptions = {}): Promise<Media> {
  signal?.throwIfAborted()
  const prepared = await prepare(file, signal)
  signal?.throwIfAborted()
  if (prepared.notice) onNotice?.(prepared.notice)
  return sendFile(prepared, { onProgress, signal })
}

export interface PreparedFile extends Omit<StartUploadInput, 'bytes'> {
  blob: Blob
  notice?: string
}

async function prepare(file: File, signal?: AbortSignal): Promise<PreparedFile> {
  const start = await readStart(file)
  const type = sniffType(start)
  if (type === 'video/mp4' || type === 'video/quicktime') return prepareVideo(file, type, signal)
  if (!type && !isBitmapImage(file)) throw new Error(`${file.name} cannot be used. Add a photo or picture, or an MP4 or MOV video.`)

  const image = await toJpeg(file, signal)
  if (!image) throw new Error(unreadableImage(file.name, type))
  return { ...image, mime: 'image/jpeg', durationMs: null, filename: renameToJpeg(file.name), notice: stillNotice(type, start) }
}

/** Types we do not know by content but a browser may still open, such as BMP. SVG has no size of its own to trust. */
const isBitmapImage = (file: File) => file.type.startsWith('image/') && !file.type.includes('svg')

async function readStart(file: File): Promise<Uint8Array> {
  if (file.size === 0) throw new Error(`${file.name} is empty.`)
  try {
    return new Uint8Array(await file.slice(0, SNIFF_BYTES).arrayBuffer())
  } catch {
    throw new Error(`${file.name} could not be read. If it is a folder, add the files inside it instead.`)
  }
}

async function prepareVideo(file: File, mime: 'video/mp4' | 'video/quicktime', signal?: AbortSignal): Promise<PreparedFile> {
  if (file.size > MAX_UPLOAD_BYTES) throw new Error(`${file.name} is ${formatBytes(file.size)}. Videos can be up to ${formatBytes(MAX_UPLOAD_BYTES)}.`)
  const details = await readVideo(file, signal)
  const known = details.width !== null && details.durationMs !== null
  const notice = known ? undefined : `This browser cannot play ${file.name}, so its size and length are not known and cannot be checked. Watch it somewhere else before you post it.`
  return { ...details, blob: file, mime, filename: file.name.slice(-200), notice }
}

function unreadableImage(name: string, type: SniffedType | null): string {
  if (type === 'image/heic') return `${name} is a HEIC photo, which this browser cannot open. Use Safari, or save the photo as JPEG first and add that.`
  return `${name} could not be opened. It may be damaged. Save it again as JPEG or PNG and add that.`
}

/** Platforms take a moving picture only as video, so what is kept is the first frame. */
function stillNotice(type: SniffedType | null, start: Uint8Array): string | undefined {
  if (type === 'image/gif') return 'GIFs are saved as a still picture of the first frame. To post one that moves, add it as an MP4 video.'
  const movingWebp = type === 'image/webp' && String.fromCharCode(...start.subarray(12, 16)) === 'VP8X' && (start[20]! & 0x02) !== 0
  return movingWebp ? 'This picture moves, and only its first frame was saved. To post one that moves, add it as an MP4 video.' : undefined
}

const renameToJpeg = (name: string) => `${name.replace(/\.[a-z0-9]{2,5}$/i, '').slice(0, 190) || 'image'}.jpg`

/** Uploads bytes that need no more preparation. On any failure the server's half is removed too. */
export async function sendFile({ blob, notice: _, ...details }: PreparedFile, { onProgress, signal }: Pick<UploadOptions, 'onProgress' | 'signal'> = {}): Promise<Media> {
  const media = await withRetries(() => api.startUpload({ ...details, bytes: blob.size }), signal)
  try {
    onProgress?.(0)
    const parts = await sendParts(media.id, blob, { onProgress, signal })
    const done = await withRetries(() => api.completeUpload(media.id, parts), signal)
    signal?.throwIfAborted()
    return done
  } catch (error) {
    // Not awaited, so canceling feels instant. The server clears what this misses within a day or so.
    void api.deleteMedia(media.id).catch(() => {})
    throw error
  }
}

async function sendParts(id: string, blob: Blob, { onProgress, signal }: Pick<UploadOptions, 'onProgress' | 'signal'>) {
  const total = Math.ceil(blob.size / UPLOAD_PART_BYTES)
  const failed = new AbortController()
  const stop = signal ? AbortSignal.any([signal, failed.signal]) : failed.signal
  const parts: { partNumber: number; etag: string }[] = []
  let next = 1
  let sent = 0

  const sendSome = async () => {
    while (next <= total) {
      const partNumber = next++
      const chunk = blob.slice((partNumber - 1) * UPLOAD_PART_BYTES, partNumber * UPLOAD_PART_BYTES)
      parts.push(await withRetries(() => api.uploadPart(id, partNumber, chunk, stop), stop))
      sent += chunk.size
      onProgress?.(sent / blob.size)
    }
  }
  try {
    await Promise.all(Array.from({ length: Math.min(PARALLEL_PARTS, total) }, sendSome))
  } catch (error) {
    failed.abort()
    throw error
  }
  return parts.sort((a, b) => a.partNumber - b.partNumber)
}

/** Whether the same request could work a moment later: no connection, too many requests, or a server fault. */
export const isTemporary = (error: unknown) => error instanceof RequestError && (error.status === 0 || error.status === 429 || error.status >= 500)

async function withRetries<T>(attempt: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (const wait of RETRY_WAITS) {
    signal?.throwIfAborted()
    try {
      return await attempt()
    } catch (error) {
      if (!isTemporary(error)) throw error
    }
    await pause(wait, signal)
  }
  return attempt()
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer)
      reject(signal!.reason)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop)
      resolve()
    }, ms)
    signal?.addEventListener('abort', stop, { once: true })
  })
}
