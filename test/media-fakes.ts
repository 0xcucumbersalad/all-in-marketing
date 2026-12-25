import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { Hono } from 'hono'
import { getDb } from '../src/worker/db'
import { type AppEnv, errorResponse } from '../src/worker/lib/http'
import { mediaRoutes } from '../src/worker/routes/media'
import { publicMediaRoutes } from '../src/worker/routes/public-media'

// In-memory stand-ins for D1 and R2, only as deep as the media routes need.

function fakeD1(sqlite: DatabaseSync) {
  const prepare = (sql: string, params: SQLInputValue[] = []) => ({
    bind: (...next: SQLInputValue[]) => prepare(sql, next),
    all: async () => ({ results: sqlite.prepare(sql).all(...params) }),
    run: async () => ({ results: sqlite.prepare(sql).all(...params) }),
    raw: async () => {
      const statement = sqlite.prepare(sql)
      statement.setReturnArrays(true)
      return statement.all(...params)
    },
  })
  return { prepare }
}

const bytesOf = async (value: ReadableStream | Uint8Array) => new Uint8Array(await new Response(value as BodyInit).arrayBuffer())

export class FakeBucket {
  objects = new Map<string, Uint8Array>()
  uploads = new Map<string, { key: string; parts: Map<number, Uint8Array> }>()
  /** Method names, in the order they were called. */
  calls: string[] = []
  /** Runs before `complete` answers. Throw to lose the answer. */
  onComplete: () => void | Promise<void> = () => {}

  async createMultipartUpload(key: string) {
    const uploadId = `upload-${this.uploads.size + 1}`
    this.uploads.set(uploadId, { key, parts: new Map() })
    return { key, uploadId }
  }

  resumeMultipartUpload(key: string, uploadId: string) {
    const open = () => {
      const upload = this.uploads.get(uploadId)
      if (!upload || upload.key !== key) throw new Error('The specified multipart upload does not exist. (10024)')
      return upload
    }
    return {
      uploadPart: async (partNumber: number, value: ReadableStream) => {
        const upload = open()
        upload.parts.set(partNumber, await bytesOf(value))
        return { partNumber, etag: `etag-${partNumber}` }
      },
      abort: async () => {
        open()
        this.calls.push('abort')
        this.uploads.delete(uploadId)
      },
      complete: async (parts: { partNumber: number }[]) => {
        const upload = open()
        const whole = new Blob(parts.map((part) => upload.parts.get(part.partNumber)! as BlobPart))
        this.objects.set(key, new Uint8Array(await whole.arrayBuffer()))
        this.uploads.delete(uploadId)
        await this.onComplete()
        return { key, size: whole.size }
      },
    }
  }

  async head(key: string) {
    const bytes = this.objects.get(key)
    return bytes ? { key, size: bytes.length } : null
  }

  async get(key: string, options: { range?: { offset: number; length: number } } = {}) {
    this.calls.push('get')
    const bytes = this.objects.get(key)
    if (!bytes) return null
    const { offset, length } = options.range ?? { offset: 0, length: bytes.length }
    const response = new Response(bytes.slice(offset, offset + length))
    return { key, size: bytes.length, body: response.body, arrayBuffer: () => response.arrayBuffer() }
  }

  async delete(key: string) {
    this.calls.push('delete')
    this.objects.delete(key)
  }
}

/** Workers has this built in: passes bytes through and fails unless there are exactly `length` of them. */
export class FakeFixedLengthStream extends TransformStream<Uint8Array, Uint8Array> {
  constructor(length: number) {
    let seen = 0
    super({
      transform(chunk, controller) {
        seen += chunk.length
        if (seen > length) throw new TypeError('Attempt to write too many bytes through a FixedLengthStream.')
        controller.enqueue(chunk)
      },
      flush() {
        if (seen !== length) throw new TypeError('FixedLengthStream did not see all expected bytes before close().')
      },
    })
  }
}

export function setUp() {
  const sqlite = new DatabaseSync(':memory:')
  const folder = path.resolve(import.meta.dirname, '../src/worker/db/migrations')
  for (const file of readdirSync(folder).filter((name) => name.endsWith('.sql')).sort()) sqlite.exec(readFileSync(path.join(folder, file), 'utf8'))

  const bucket = new FakeBucket()
  const env = { DB: fakeD1(sqlite), MEDIA: bucket } as unknown as Env
  const app = new Hono<AppEnv>()
  app.onError((error, c) => errorResponse(c, error))
  app.use(async (c, next) => {
    c.set('db', getDb(c.env))
    await next()
  })
  app.route('/', publicMediaRoutes)
  app.route('/api', mediaRoutes)

  const send = (method: string, url: string, options: { json?: unknown; body?: BodyInit; headers?: Record<string, string> } = {}) =>
    app.request(url, { method, headers: options.headers, body: options.json === undefined ? options.body : JSON.stringify(options.json) }, env)
  const rowCount = () => sqlite.prepare('SELECT COUNT(*) AS n FROM media').get()!.n
  const usePost = (mediaId: string) => {
    const postId = `post-for-${mediaId}`
    sqlite.prepare('INSERT INTO posts (id, created_at, updated_at) VALUES (?, 1, 1)').run(postId)
    sqlite.prepare('INSERT INTO post_media (post_id, media_id, position) VALUES (?, ?, 0)').run(postId, mediaId)
  }
  return { sqlite, bucket, env, send, rowCount, usePost }
}

/** A file of `size` bytes that starts like a JPEG and whose every byte depends on its position. */
export function jpegOf(size: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(size)
  for (let index = 0; index < size; index++) bytes[index] = index % 251
  bytes.set([0xff, 0xd8, 0xff, 0xe0])
  return bytes
}
