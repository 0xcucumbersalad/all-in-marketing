import { type Db, getDb } from '../../src/worker/db'
import type { PublishMessage } from '../../src/worker/publish/dispatch'
import { FakeD1 } from './d1'

export interface QueuedMessage {
  body: PublishMessage
  delaySeconds: number
}

/** Collects what is sent. `down` makes sending fail. */
export class FakeQueue {
  messages: QueuedMessage[] = []
  down = false
  /** Runs before a send is accepted. Throw to refuse that one. */
  beforeSend: (bodies: PublishMessage[]) => void = () => {}

  async send(body: PublishMessage, options: { delaySeconds?: number } = {}) {
    await this.sendBatch([{ body, ...options }])
  }

  async sendBatch(messages: Iterable<{ body: PublishMessage; delaySeconds?: number }>) {
    const list = [...messages].map(({ body, delaySeconds = 0 }) => ({ body, delaySeconds }))
    if (this.down) throw new Error('Queue is down')
    if (list.length > 100) throw new Error('sendBatch takes 100 messages')
    if (list.some((message) => !Number.isInteger(message.delaySeconds) || message.delaySeconds < 0 || message.delaySeconds > 86_400)) {
      throw new Error('delaySeconds is out of range')
    }
    this.beforeSend(list.map((message) => message.body))
    this.messages.push(...list)
  }

  /** Empties the queue, returning what was in it. */
  drain(): QueuedMessage[] {
    return this.messages.splice(0)
  }
}

/** Just enough of R2 to read objects whole or by range. */
export class FakeBucket {
  readonly objects = new Map<string, Uint8Array>()
  reads: { key: string; offset: number; length: number }[] = []
  down = false

  async get(key: string, options: { range?: { offset: number; length: number } } = {}) {
    if (this.down) throw new Error('R2 is down')
    const object = this.objects.get(key)
    if (!object) return null
    const { offset, length } = options.range ?? { offset: 0, length: object.length }
    this.reads.push({ key, offset, length })
    return new Response(object.slice(offset, offset + length))
  }
}

export interface TestEnv {
  env: Env
  db: Db
  d1: FakeD1
  queue: FakeQueue
  bucket: FakeBucket
}

/** A Worker environment with a real schema and nothing in it. */
export function createTestEnv(): TestEnv {
  const d1 = new FakeD1()
  const queue = new FakeQueue()
  const bucket = new FakeBucket()
  const env = {
    DB: d1.binding,
    PUBLISH_QUEUE: queue,
    MEDIA: bucket,
    PUBLIC_URL: 'https://runsheet.example',
    ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  } as unknown as Env
  return { env, db: getDb(env), d1, queue, bucket }
}

/** Queue messages as the consumer receives them, with what became of each. */
export function createBatch(targetIds: string[]) {
  const settled: Record<string, 'ack' | 'retry'>[] = []
  const messages = targetIds.map((targetId, index) => {
    const record: Record<string, 'ack' | 'retry'> = {}
    settled.push(record)
    return {
      id: `message-${index}`,
      timestamp: new Date(),
      attempts: 1,
      body: { targetId },
      ack: () => void (record[targetId] ??= 'ack'),
      retry: () => void (record[targetId] ??= 'retry'),
    }
  })
  const batch = { queue: 'publish', messages } as unknown as MessageBatch<PublishMessage>
  return { batch, settled }
}
