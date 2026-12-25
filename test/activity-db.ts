import { readFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { drizzle } from 'drizzle-orm/d1'
import { Hono } from 'hono'
import * as schema from '../src/worker/db/schema'
import { type AppEnv, errorResponse } from '../src/worker/lib/http'
import { activityRoutes } from '../src/worker/routes/activity'

const migration = readFileSync(path.resolve(import.meta.dirname, '../src/worker/db/migrations/0000_init.sql'), 'utf8')

export const NOW = 1_800_000_000_000

/** The parts of D1 that Drizzle calls, on a real SQLite database with the real migration. */
function fakeD1(sqlite: DatabaseSync, seen: string[]) {
  const prepare = (query: string, params: SQLInputValue[] = []) => {
    const run = (asArrays: boolean) => {
      seen.push(query)
      const statement = sqlite.prepare(query)
      statement.setReturnArrays(asArrays)
      return statement.all(...params)
    }
    return {
      bind: (...values: SQLInputValue[]) => prepare(query, values),
      all: async () => ({ success: true, results: run(false), meta: {} }),
      run: async () => ({ success: true, results: run(false), meta: {} }),
      raw: async () => run(true),
      /** For `batch`, which must not yield between statements. */
      runNow: () => ({ success: true, results: run(false), meta: {} }),
    }
  }
  return {
    prepare,
    batch: async (statements: ReturnType<typeof prepare>[]) => {
      sqlite.exec('BEGIN')
      try {
        const results = statements.map((statement) => statement.runNow())
        sqlite.exec('COMMIT')
        return results
      } catch (error) {
        sqlite.exec('ROLLBACK')
        throw error
      }
    },
  }
}

type Row = Record<string, SQLInputValue>

export function setUp() {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec('PRAGMA foreign_keys = ON')
  sqlite.exec(migration)
  /** Every statement that ran, for checking query plans. */
  const seen: string[] = []
  const DB = fakeD1(sqlite, seen) as unknown as D1Database

  const insert = (table: string, row: Row) =>
    sqlite.prepare(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row))

  const channel = (id: string, row: Row = {}) =>
    insert('channels', { id, platform: 'x', external_id: id, handle: `@${id}`, display_name: id, is_demo: 1, credentials: 'secret-ciphertext', created_at: NOW, updated_at: NOW, ...row })
  const post = (id: string, row: Row = {}) => insert('posts', { id, body: `Text of ${id}`, status: 'attention', scheduled_at: NOW, created_at: NOW, updated_at: NOW, ...row })
  const target = (id: string, postId: string, channelId: string, status: string, row: Row = {}) =>
    insert('post_targets', { id, post_id: postId, channel_id: channelId, status, updated_at: NOW, ...row })

  const app = new Hono<AppEnv>()
  app.onError((error, c) => errorResponse(c, error))
  app.use(async (c, next) => {
    c.set('db', drizzle(DB, { schema }))
    await next()
  })
  app.route('/', activityRoutes)

  const get = async <T>(url: string): Promise<T> => {
    const response = await app.request(url, {}, { DB })
    if (response.status !== 200) throw new Error(`${response.status} ${await response.text()}`)
    return response.json()
  }
  const send = async (url: string, json: unknown = {}) => {
    const response = await app.request(url, { method: 'POST', body: JSON.stringify(json), headers: { 'Content-Type': 'application/json' } }, { DB })
    return { status: response.status, body: (await response.json()) as Record<string, unknown> & { error?: { code: string; message: string } } }
  }
  const row = (table: string, id: string) => ({ ...sqlite.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) }) as Row
  const eventsOf = (targetId: string) => sqlite.prepare('SELECT kind, message FROM events WHERE target_id = ? ORDER BY id').all(targetId).map((event) => ({ ...event }))

  return { sqlite, seen, insert, channel, post, target, get, send, row, eventsOf }
}
