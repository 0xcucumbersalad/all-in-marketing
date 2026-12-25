import { sql, type SQLWrapper } from 'drizzle-orm'
import { drizzle, type DrizzleD1Database } from 'drizzle-orm/d1'
import * as schema from './schema'

export type Db = DrizzleD1Database<typeof schema>

export const getDb = (env: Env): Db => drizzle(env.DB, { schema })

/** `column IN (values)` as one bound parameter. D1 allows 100 per query, which `inArray` can exceed. */
export const inList = (column: SQLWrapper, values: readonly string[]) =>
  sql`${column} IN (SELECT value FROM json_each(${JSON.stringify(values)}))`

export { schema }
