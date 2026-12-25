import { count } from 'drizzle-orm'
import { Hono } from 'hono'
import { setupSchema } from '../../shared/contract'
import { getAuth } from '../auth'
import { type Db, schema } from '../db'
import { secretsMatch } from '../lib/crypto'
import { type AppEnv, HttpError, readJson } from '../lib/http'
import { saveAddress } from '../lib/settings'

export const setupRoutes = new Hono<AppEnv>()

const hasOwner = async (db: Db) => ((await db.select({ n: count() }).from(schema.user))[0]?.n ?? 0) > 0

setupRoutes.get('/setup', async (c) => c.json({ needed: !(await hasOwner(c.get('db'))) }))

/** Creates the owner, once. The setup code stops a stranger from claiming a fresh deployment. */
setupRoutes.post('/setup', async (c) => {
  const db = c.get('db')
  const input = await readJson(c, setupSchema)
  if (await hasOwner(db)) throw new HttpError(409, 'already_set_up', 'The owner account already exists. Sign in instead.')
  if (!c.env.SETUP_CODE || !(await secretsMatch(input.code, c.env.SETUP_CODE))) {
    throw new HttpError(403, 'wrong_code', 'That setup code does not match SETUP_CODE on the Worker.')
  }
  const created = await getAuth(c.env, db, c.req.url, { allowSignUp: true }).api.signUpEmail({
    body: { name: input.name, email: input.email, password: input.password },
    headers: c.req.raw.headers,
    asResponse: true,
  })
  // Whoever knows the setup code opened the app at its real address, so nobody has to write it down anywhere.
  const { origin } = new URL(c.req.url)
  if (created.ok && origin !== c.env.PUBLIC_URL) await saveAddress(db, origin)
  return created
})
