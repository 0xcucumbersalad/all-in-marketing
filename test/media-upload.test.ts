import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UPLOAD_PART_BYTES } from '../src/shared/contract'
import { fitInto } from '../src/app/lib/image'
import { sniffType } from '../src/app/lib/media-type'
import { type PreparedFile, sendFile, uploadFile } from '../src/app/lib/upload'

interface Call {
  method: string
  path: string
  size: number
}

/** Plays the server. `answer` can return a status to fail with, or a promise to hold the request. */
function fakeServer(answer: (call: Call, nth: number) => number | void | Promise<void> = () => {}) {
  const calls: Call[] = []
  let running = 0
  const seen = { most: 0 }
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const call = { method: init.method!, path: url.replace('/api', ''), size: init.body instanceof Blob ? init.body.size : 0 }
    calls.push(call)
    const nth = calls.filter((other) => other.method === call.method && other.path === call.path).length
    running++
    seen.most = Math.max(seen.most, running)
    try {
      init.signal?.throwIfAborted()
      const canceled = new Promise<never>((_, reject) => init.signal?.addEventListener('abort', () => reject(init.signal!.reason)))
      const status = await Promise.race([Promise.resolve(answer(call, nth)), canceled])
      if (status === 0) throw new TypeError('Failed to fetch')
      if (status) return Response.json({ error: { code: 'x', message: `Status ${status}` } }, { status })
    } finally {
      running--
    }
    if (call.method === 'DELETE') return new Response(null, { status: 204 })
    const part = /parts\/(\d+)$/.exec(call.path)
    return Response.json(part ? { partNumber: Number(part[1]), etag: `etag-${part[1]}` } : { id: 'm1', ready: call.path.endsWith('/complete') })
  })
  const to = (method: string, end = '') => calls.filter((call) => call.method === method && call.path.endsWith(end))
  return { calls, to, seen }
}

const video = (size: number): PreparedFile => ({ blob: new Blob([new Uint8Array(size)]), mime: 'video/mp4', filename: 'clip.mp4', width: 1920, height: 1080, durationMs: 5_000 })

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('sending a file', () => {
  it('splits it into full parts and a rest, a few at a time, and finishes in order', async () => {
    const { calls, to, seen } = fakeServer((call) => (call.path.endsWith('/1') ? new Promise((resolve) => setTimeout(resolve, 50)) : undefined))
    const progress: number[] = []
    const bodies: string[] = []
    const inner = globalThis.fetch
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      if (url.endsWith('/complete')) bodies.push(String(init.body))
      return inner(url, init)
    })
    const sending = sendFile(video(UPLOAD_PART_BYTES * 4 + 7), { onProgress: (fraction) => progress.push(fraction) })
    await vi.runAllTimersAsync()
    expect(await sending).toMatchObject({ ready: true })

    expect(to('PUT').map((call) => call.size).toSorted((a, b) => a - b)).toEqual([7, ...Array(4).fill(UPLOAD_PART_BYTES)])
    expect(seen.most).toBe(3)
    expect(JSON.parse(bodies[0]!).parts.map((part: { partNumber: number }) => part.partNumber)).toEqual([1, 2, 3, 4, 5])
    expect(progress).toEqual(progress.toSorted((a, b) => a - b))
    expect(progress.at(-1)).toBe(1)
    expect(calls.at(-1)!.path).toBe('/media/m1/complete')
  })

  it('tries a part again after a lost connection or a server error', async () => {
    const { to } = fakeServer((call, nth) => (call.path.endsWith('parts/1') ? [0, 502][nth - 1] : undefined))
    const sending = sendFile(video(100))
    await vi.runAllTimersAsync()
    expect(await sending).toMatchObject({ ready: true })
    expect(to('PUT')).toHaveLength(3)
    expect(to('DELETE')).toHaveLength(0)
  })

  it('gives up at once on a refusal, stops the other parts, and cancels on the server', async () => {
    const { to } = fakeServer((call) => (call.path.endsWith('parts/2') ? 400 : call.method === 'PUT' ? new Promise(() => {}) : undefined))
    const sending = expect(sendFile(video(UPLOAD_PART_BYTES * 8))).rejects.toThrow('Status 400')
    await vi.runAllTimersAsync()
    await sending
    expect(to('PUT')).toHaveLength(3)
    expect(to('DELETE', '/media/m1')).toHaveLength(1)
  })

  it('stops and cancels on the server when aborted', async () => {
    const { to } = fakeServer((call) => (call.method === 'PUT' ? new Promise(() => {}) : undefined))
    const stop = new AbortController()
    const sending = expect(sendFile(video(100), { signal: stop.signal })).rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(10)
    stop.abort()
    await sending
    expect(to('DELETE', '/media/m1')).toHaveLength(1)
  })

  it('does not wait out a retry pause when aborted', async () => {
    const { to } = fakeServer((call) => (call.method === 'PUT' ? 503 : undefined))
    const stop = new AbortController()
    const sending = expect(sendFile(video(100), { signal: stop.signal })).rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(100)
    stop.abort()
    await sending
    expect(to('PUT')).toHaveLength(1)
  })
})

describe('refusing files', () => {
  it.each([
    ['notes.pdf', '%PDF-1.7', 'application/pdf', 'notes.pdf cannot be used'],
    ['clip.webm', '\x1a\x45\xdf\xa3', 'video/webm', 'clip.webm cannot be used'],
    ['logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>', 'image/svg+xml', 'logo.svg cannot be used'],
    ['nothing.jpg', '', 'image/jpeg', 'nothing.jpg is empty'],
  ])('explains why %s does not work, before contacting the server', async (name, content, type, message) => {
    const { calls } = fakeServer()
    await expect(uploadFile(new File([content], name, { type }))).rejects.toThrow(message)
    expect(calls).toHaveLength(0)
  })
})

describe('fitting an image into the size limit', () => {
  /** Stands in for JPEG encoding: bytes grow with area and quality. */
  const render = (bytesPerPixel: number, tries: string[]) => (width: number, height: number) => async (quality: number) => {
    tries.push(`${width}x${height}@${quality}`)
    return new Blob([new Uint8Array(Math.round(width * height * quality * bytesPerPixel))])
  }

  it('never enlarges, and keeps the best quality when it fits', async () => {
    const tries: string[] = []
    expect(await fitInto(1_000_000, 800, 600, render(0.1, tries))).toMatchObject({ width: 800, height: 600 })
    expect(tries).toEqual(['800x600@0.92'])
  })

  it('scales the long side to 2160', async () => {
    expect(await fitInto(1_000_000, 3000, 6000, render(0.01, []))).toMatchObject({ width: 1080, height: 2160 })
  })

  it('lowers quality before size, and ends under the limit', async () => {
    const tries: string[] = []
    const result = await fitInto(1_000_000, 2160, 2160, render(0.4, tries))
    expect(tries.slice(0, 5)).toEqual(['2160x2160@0.92', '2160x2160@0.85', '2160x2160@0.78', '2160x2160@0.7', '1836x1836@0.92'])
    expect(result.blob.size).toBeLessThan(1_000_000)
    expect(result.width).toBe(result.height)
  })

  it('keeps at least one pixel on the short side', async () => {
    expect(await fitInto(1_000_000, 10_000, 1, render(0.1, []))).toMatchObject({ width: 2160, height: 1 })
  })
})

describe('telling file types apart by content', () => {
  const bytes = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0))
  it.each([
    ['\xff\xd8\xff\xe1', 'image/jpeg'],
    ['\x89PNG\r\n\x1a\n', 'image/png'],
    ['RIFF\x10\0\0\0WEBPVP8 ', 'image/webp'],
    ['RIFF\x10\0\0\0WAVEfmt ', null],
    ['GIF89a', 'image/gif'],
    ['\0\0\0\x20ftypisom', 'video/mp4'],
    ['\0\0\0\x20ftypXAVC', 'video/mp4'],
    ['\0\0\0\x14ftypqt  ', 'video/quicktime'],
    ['\0\0\0\x08wide\0\0\0\0mdat', 'video/quicktime'],
    ['\0\0\0\x18ftypheic', 'image/heic'],
    ['\0\0\0\x18ftypavif', 'image/avif'],
    ['\0\0\0\x18ftypM4A ', null],
    ['<!doctype html>', null],
    ['', null],
  ])('%j is %s', (start, type) => expect(sniffType(bytes(start))).toBe(type))
})
