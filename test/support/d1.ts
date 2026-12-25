import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'

const MIGRATIONS = path.resolve(import.meta.dirname, '../../src/worker/db/migrations')
const MAX_BOUND = 100

/**
 * D1 on an in-memory SQLite with the real migrations, so tests run the real
 * SQL. Keeps the D1 rules that plain SQLite does not have: 100 bound
 * parameters, no `undefined`, a batch is one transaction, and every call gives
 * other work a chance to run in between.
 */
export class FakeD1 {
  readonly sqlite = new DatabaseSync(':memory:')
  /** Called with the SQL before each statement. Throw to make the database fail there. */
  beforeStatement: (sql: string) => void = () => {}

  constructor() {
    for (const file of readdirSync(MIGRATIONS).filter((name) => name.endsWith('.sql')).sort()) {
      this.sqlite.exec(readFileSync(path.join(MIGRATIONS, file), 'utf8'))
    }
  }

  /** As the binding the Worker sees. */
  get binding(): D1Database {
    return this as unknown as D1Database
  }

  prepare(sql: string) {
    return new Statement(this, sql, [])
  }

  async batch(statements: Statement[]) {
    await turn()
    this.sqlite.exec('BEGIN')
    try {
      const results = statements.map((statement) => statement.execute())
      this.sqlite.exec('COMMIT')
      return results
    } catch (error) {
      this.sqlite.exec('ROLLBACK')
      throw error
    }
  }

  /** Reads rows directly, for assertions. */
  rows<T = Record<string, unknown>>(sql: string, ...values: SQLInputValue[]): T[] {
    return this.sqlite.prepare(sql).all(...values) as T[]
  }
}

class Statement {
  constructor(
    private readonly d1: FakeD1,
    private readonly sql: string,
    private readonly values: SQLInputValue[],
  ) {}

  bind(...values: unknown[]) {
    if (values.length > MAX_BOUND) throw new Error(`D1_ERROR: too many SQL variables (${values.length})`)
    return new Statement(this.d1, this.sql, values.map(toSqlite))
  }

  execute() {
    this.d1.beforeStatement(this.sql)
    const results = this.d1.sqlite.prepare(this.sql).all(...this.values)
    return { success: true, results, meta: {} }
  }

  async all() {
    await turn()
    return this.execute()
  }

  run() {
    return this.all()
  }

  async first(column?: string) {
    const [row] = (await this.all()).results
    if (!row) return null
    return column ? row[column] : row
  }

  async raw() {
    await turn()
    this.d1.beforeStatement(this.sql)
    const statement = this.d1.sqlite.prepare(this.sql)
    statement.setReturnArrays(true)
    return statement.all(...this.values)
  }
}

const turn = () => new Promise<void>((resolve) => setImmediate(resolve))

function toSqlite(value: unknown): SQLInputValue {
  if (value === undefined) throw new Error("D1_TYPE_ERROR: Type 'undefined' not supported")
  if (typeof value === 'boolean') return value ? 1 : 0
  return value as SQLInputValue
}
