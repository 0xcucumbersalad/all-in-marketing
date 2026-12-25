import { and, asc, count, eq, inArray, ne, or } from 'drizzle-orm'
import { Hono } from 'hono'
import { type PlatformId, PLATFORMS } from '../../shared/platforms'
import { toHttpError } from '../connect'
import { type Db, inList, schema } from '../db'
import { type AppEnv, HttpError, notFound } from '../lib/http'
import { newId } from '../lib/ids'
import { toChannel } from '../lib/serialize'
import { applySettings } from '../lib/settings'
import { getAdapter } from '../platforms'
import { PlatformError } from '../platforms/errors'
import { freshCredentials } from '../publish/credentials'
import { rollupPost } from '../publish/rollup'

const { adAccounts, channels, posts, postTargets } = schema
type ChannelRow = typeof channels.$inferSelect

export const channelRoutes = new Hono<AppEnv>()
channelRoutes.use('/channels/:id/check', applySettings)

channelRoutes.get('/channels', async (c) => {
  const rows = await c
    .get('db')
    .select()
    .from(channels)
    .where(ne(channels.status, 'disconnected'))
    .orderBy(asc(channels.platform), asc(channels.displayName))
  return c.json(rows.map(toChannel))
})

/** An account that is connected, or needs reconnecting. */
async function requireChannel(db: Db, id: string): Promise<ChannelRow> {
  const [row] = await db
    .select()
    .from(channels)
    .where(and(eq(channels.id, id), ne(channels.status, 'disconnected')))
  if (!row) throw new HttpError(404, 'not_found', 'That account is not connected. Reload to see the accounts that are.')
  return row
}

// -------------------------------------------------------------- demo accounts

// The same ids as the sample data in scripts/setup.ts, so the two never double up.
const DEMO_ACCOUNTS: Record<PlatformId, { externalId: string; handle: string }> = {
  facebook: { externalId: 'demo-fb', handle: 'Demo Page' },
  instagram: { externalId: 'demo-ig', handle: 'demo' },
  x: { externalId: 'demo-x', handle: '@demo' },
  bluesky: { externalId: 'demo-bsky', handle: '@demo.example' },
  threads: { externalId: 'demo-threads', handle: 'demo' },
}

/** Answers with the accounts it added, which may be none. */
channelRoutes.post('/channels/demo', async (c) => {
  const db = c.get('db')
  const present = await db
    .select({ platform: channels.platform })
    .from(channels)
    .where(and(eq(channels.isDemo, true), ne(channels.status, 'disconnected')))
  const missing = (Object.keys(DEMO_ACCOUNTS) as PlatformId[]).filter((platform) => !present.some((row) => row.platform === platform))
  const now = Date.now()
  const added: ChannelRow[] = []
  for (const platform of missing) {
    const back = { status: 'active' as const, statusReason: null, updatedAt: now }
    const [row] = await db
      .insert(channels)
      .values({ id: newId(), platform, ...DEMO_ACCOUNTS[platform], displayName: `Demo ${PLATFORMS[platform].name}`, isDemo: true, createdAt: now, ...back })
      .onConflictDoUpdate({ target: [channels.platform, channels.externalId], set: back })
      .returning()
    added.push(row!)
  }
  await db.insert(adAccounts).values({ id: newId(), externalId: 'act_demo', name: 'Demo ads', currency: 'USD', isDemo: true, createdAt: now }).onConflictDoNothing()
  return c.json(added.map(toChannel))
})

// -------------------------------------------------------------------- check

const RECONNECT = 'Reconnect this account.'

/**
 * Why the saved sign-in cannot be used, in words, or null when nothing is
 * wrong with it. Throws when the platform gave no clear answer.
 */
async function signInProblem(env: Env, db: Db, channel: ChannelRow): Promise<string | null> {
  const platform = PLATFORMS[channel.platform].name
  const adapter = getAdapter(channel)
  const doubted = channel.status === 'needs_reconnect'
  try {
    // The platform turned this sign-in down before, so only a renewal that succeeds proves it works again.
    await freshCredentials(env, db, channel, doubted ? { ...adapter, refreshWithinMs: Infinity } : adapter)
  } catch (error) {
    if (error instanceof PlatformError && error.code === 'auth') return error.message
    if (error instanceof PlatformError) throw toHttpError(error)
    throw error
  }
  const { credentials, tokenExpiresAt } = await requireChannel(db, channel.id)
  if (tokenExpiresAt !== null && tokenExpiresAt <= Date.now()) return `The sign-in at ${platform} has run out. ${RECONNECT}`
  if (doubted && credentials === channel.credentials) return channel.statusReason ?? `${platform} turned down the saved sign-in. ${RECONNECT}`
  return null
}

channelRoutes.post('/channels/:id/check', async (c) => {
  const db = c.get('db')
  const channel = await requireChannel(db, c.req.param('id'))
  const problem = channel.isDemo ? null : await signInProblem(c.env, db, channel)
  const { credentials } = await requireChannel(db, channel.id)
  await db
    .update(channels)
    .set({ status: problem ? 'needs_reconnect' : 'active', statusReason: problem, updatedAt: Date.now() })
    // Not over a disconnect or a reconnect that happened while the platform was answering.
    .where(and(eq(channels.id, channel.id), ne(channels.status, 'disconnected'), credentials === null ? undefined : eq(channels.credentials, credentials)))
  return c.json(toChannel(await requireChannel(db, channel.id)))
})

// --------------------------------------------------------------- disconnect

/** Refuses while posts are booked on the account. `?force=1` takes the account out of them first. */
channelRoutes.delete('/channels/:id', async (c) => {
  const db = c.get('db')
  const channel = await requireChannel(db, c.req.param('id'))
  const who = `${channel.displayName} on ${PLATFORMS[channel.platform].name}`

  // One that lost its connection is looked up on its next run. Forgetting it now could mean posting it twice later.
  const inDoubt = and(eq(postTargets.status, 'queued'), eq(postTargets.errorCode, 'connection_lost'))
  const [sending] = await db
    .select({ n: count() })
    .from(postTargets)
    .where(and(eq(postTargets.channelId, channel.id), or(inArray(postTargets.status, ['publishing', 'waiting']), inDoubt)))
  if (sending!.n > 0) {
    throw new HttpError(409, 'publishing', `A post is going out to ${who} right now. Disconnect it once that has finished.`)
  }

  // `queued` too: it waits for a job or a retry, and a job whose target is gone does nothing.
  const waiting = and(eq(postTargets.channelId, channel.id), inArray(postTargets.status, ['scheduled', 'queued']))
  const booked = (await db.select({ postId: postTargets.postId }).from(postTargets).where(waiting)).map((row) => row.postId)
  if (booked.length > 0 && c.req.query('force') !== '1') {
    const what = booked.length === 1 ? '1 post is scheduled' : `${booked.length} posts are scheduled`
    throw new HttpError(409, 'has_scheduled', `${what} for ${who}.`)
  }

  await db.batch([
    db
      .update(channels)
      .set({ credentials: null, tokenExpiresAt: null, refreshLockedUntil: 0, status: 'disconnected', statusReason: null, updatedAt: Date.now() })
      .where(eq(channels.id, channel.id)),
    db.delete(postTargets).where(and(waiting, inList(postTargets.postId, booked))),
    ...booked.map((postId) => rollupPost(db, postId)),
    // A post left without accounts is a draft again, and drafts have no time.
    db.update(posts).set({ scheduledAt: null }).where(and(inList(posts.id, booked), eq(posts.status, 'draft'))),
  ])
  return c.body(null, 204)
})
