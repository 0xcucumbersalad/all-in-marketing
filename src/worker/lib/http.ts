import type { Context } from 'hono'
import { z } from 'zod'
import type { ApiError } from '../../shared/contract'
import type { Db } from '../db'

export interface AppEnv {
  Bindings: Env
  Variables: { db: Db; userId: string }
}
export type AppContext = Context<AppEnv>

type ErrorStatus = 400 | 401 | 403 | 404 | 409 | 413 | 422 | 429 | 500 | 502 | 503

/** Throw from any route. `message` is shown to the person as is. */
export class HttpError extends Error {
  constructor(
    readonly status: ErrorStatus,
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

export const notFound = (what: string) => new HttpError(404, 'not_found', `${what} was not found. It may have been deleted.`)

export async function readJson<S extends z.ZodType>(c: AppContext, schema: S): Promise<z.output<S>> {
  let raw: unknown
  try {
    raw = await c.req.json()
  } catch {
    throw new HttpError(400, 'bad_json', 'The request was not valid JSON.')
  }
  return parse(schema, raw)
}

export const readQuery = <S extends z.ZodType>(c: AppContext, schema: S): z.output<S> => parse(schema, c.req.query())

function parse<S extends z.ZodType>(schema: S, raw: unknown): z.output<S> {
  const result = schema.safeParse(raw)
  if (result.success) return result.data
  const issue = result.error.issues[0]
  const where = issue?.path.join('.')
  throw new HttpError(422, 'invalid', where ? `${where}: ${issue?.message}` : (issue?.message ?? 'Invalid request.'))
}

export function errorResponse(c: AppContext, error: unknown): Response {
  if (error instanceof HttpError) {
    return c.json<ApiError>({ error: { code: error.code, message: error.message } }, error.status)
  }
  log('error', 'request_failed', { path: c.req.path, error: describe(error) })
  return c.json<ApiError>({ error: { code: 'internal', message: 'Something broke on our side. Try again.' } }, 500)
}

export const describe = (error: unknown) => (error instanceof Error ? `${error.name}: ${error.message}` : String(error))

/** Structured log line. Never pass tokens, credentials or full post text. */
export function log(level: 'info' | 'warn' | 'error', event: string, fields: Record<string, unknown> = {}) {
  console[level](JSON.stringify({ event, ...fields }))
}
